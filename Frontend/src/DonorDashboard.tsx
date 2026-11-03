import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, PackagePlus, ScanLine, HeartHandshake, History, UserRound, LogOut, Bell, Search,
  ArrowUpRight, CheckCircle2, Truck, Leaf, Menu, X, ChevronRight, CircleHelp, ShieldCheck, Activity, Boxes,
  GitMerge, Phone, MapPin, CalendarClock, Building2, Clock, Camera, Trash2, RefreshCw
} from 'lucide-react';

type Role = 'donor' | 'ngo' | 'admin';
type User = { id: string; email: string; role: Role; displayName: string };
type Notice = { type: 'success' | 'error' | 'info'; text: string };
type Section = 'Overview' | 'Donate Items' | 'AI Item Scanner' | 'My Donations' | 'NGO Requests' | 'Matches' | 'Delivery Proof' | 'Profile & Settings';

const API_BASE = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');

// 50 donation items (10 per group) + "Others" as the last option
const ITEM_GROUPS: Record<string, string[]> = {
  Clothing: ['T-Shirts', 'Shirts', 'Trousers', 'Jeans', 'Sweaters', 'Jackets', 'Blankets', 'School Uniforms', 'Shoes', 'Sarees'],
  Food: ['Rice', 'Wheat Flour', 'Pulses (Dal)', 'Cooking Oil', 'Sugar', 'Salt', 'Packaged Food', 'Canned Food', 'Baby Food', 'Dry Fruits'],
  Books: ['School Textbooks', 'Story Books', 'Notebooks', 'Dictionaries', 'Competitive Exam Books', 'Children Books', 'Reference Books', 'Workbooks', 'Encyclopedias', 'Drawing Books'],
  Electronics: ['Laptops', 'Desktop Computers', 'Tablets', 'Smartphones', 'Keyboards', 'Computer Mouse', 'Monitors', 'Printers', 'Headphones', 'Chargers'],
  Other: ['School Bags', 'Stationery Kits', 'Pens and Pencils', 'Water Bottles', 'Utensils', 'Cookware', 'Furniture', 'Chairs', 'Tables', 'First Aid Kits'],
};
const ITEM_TO_CATEGORY: Record<string, string> = Object.fromEntries(Object.entries(ITEM_GROUPS).flatMap(([c, items]) => items.map(i => [i, c])));
const CAT_COLORS: Record<string, string> = { Clothing: '#F26B1D', Food: '#0F9D8A', Books: '#2F5BEA', Electronics: '#7C3AED', Other: '#94A3B8' };
const STATUS_COLORS: Record<string, string> = { Pending: '#F59E0B', Approved: '#2F5BEA', Scheduled: '#7C3AED', Completed: '#0F9D8A', Rejected: '#E11D48' };

// ---- Units ----
const UNITS = ['pcs', 'kg', 'g', 'litre', 'ml', 'packets', 'boxes', 'pairs', 'sets', 'dozen'];

// item choose karte hi sahi unit auto-select ho
const DEFAULT_UNIT: Record<string, string> = {
  Rice: 'kg', 'Wheat Flour': 'kg', 'Pulses (Dal)': 'kg', Sugar: 'kg', Salt: 'kg', 'Dry Fruits': 'kg',
  'Cooking Oil': 'litre', 'Water Bottles': 'pcs',
  'Packaged Food': 'packets', 'Canned Food': 'pcs', 'Baby Food': 'packets',
  Shoes: 'pairs', 'Stationery Kits': 'sets', 'First Aid Kits': 'boxes',
};
const unitFor = (item: string) => DEFAULT_UNIT[item] || 'pcs';
// API se unit kisi bhi shape me aaye (purani donations me nahi hoga -> pcs)
const getUnit = (o: any): string => o?.unit || o?.quantityUnit || o?.quantity_unit || 'pcs';

// Fallback: agar API abhi unit wapas nahi bhejti, to is browser se bani donations ka unit yaad rakho.
const UNIT_STORE = 'aibridge:donation-units';
const readUnits = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(UNIT_STORE) || '{}'); } catch { return {}; } };
const saveUnit = (key: string, u: string) => { try { const m = readUnits(); m[key] = u; localStorage.setItem(UNIT_STORE, JSON.stringify(m)); } catch { /* storage unavailable */ } };
const removeUnit = (key: string) => { try { const m = readUnits(); delete m[key]; localStorage.setItem(UNIT_STORE, JSON.stringify(m)); } catch { /* storage unavailable */ } };
const getDonationUnit = (d: any): string => d?.unit || d?.quantityUnit || d?.quantity_unit || (d?.id != null ? readUnits()[`d:${d.id}`] : '') || 'pcs';
const fmtQty = (q: unknown, u?: string) => `${q ?? 0} ${u || 'pcs'}`;

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=IBM+Plex+Sans:wght@400;500;600&display=swap');
.dd{box-sizing:border-box;width:100%;min-width:0;--ink:#0E1726;--ink2:#16233A;--canvas:#EDF0F4;--line:#D9DFE7;--muted:#5B6779;--orange:#F26B1D;--teal:#0F9D8A;--blue:#2F5BEA;
font-family:'IBM Plex Sans',system-ui,sans-serif;background:var(--canvas);color:var(--ink)}
.dd *{box-sizing:border-box}
.dd main{width:0;min-width:0;flex:1 1 auto}
.dd main>div{width:100%;max-width:none}
@media(max-width:640px){.dd main>div{padding:12px}.dd .panel{border-radius:9px}}
.dd .dh{font-family:'Barlow',sans-serif;letter-spacing:-.01em}
.dd .panel{background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 0 rgba(14,23,38,.04)}
.dd .field{width:100%;border:1px solid var(--line);background:#fff;border-radius:8px;padding:.65rem .85rem;font-size:.875rem;color:var(--ink);outline:none}
.dd .field:focus{border-color:var(--orange);box-shadow:0 0 0 3px rgba(242,107,29,.15)}
.dd .btn{background:var(--orange);color:#fff;font-weight:600;border-radius:8px;transition:transform .15s,box-shadow .15s,background .15s}
.dd .btn:hover{background:#DB5A10;transform:translateY(-1px);box-shadow:0 8px 18px rgba(242,107,29,.28)}
.dd .btn:disabled{opacity:.55;transform:none;box-shadow:none}
.dd .grid-bg{background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:28px 28px}
.dd .live{position:relative}.dd .live::after{content:'';position:absolute;inset:0;border-radius:9999px;background:#22C55E;animation:ping 1.8s cubic-bezier(0,0,.2,1) infinite}
@keyframes ping{75%,100%{transform:scale(2.6);opacity:0}}
@keyframes draw{from{stroke-dashoffset:var(--len)}to{stroke-dashoffset:0}}
@keyframes rise{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.dd .line-anim{stroke-dasharray:var(--len);animation:draw 1.4s ease-out both}
.dd .bar-anim{transform-origin:bottom;animation:rise .8s ease-out both}
.dd .scan{position:absolute;inset:0 auto 0 0;width:35%;background:linear-gradient(90deg,transparent,rgba(242,107,29,.25),transparent);animation:sweep 2.6s linear infinite}
.dd tbody tr:hover{background:#F6F8FB}
@media(prefers-reduced-motion:reduce){.dd *{animation:none!important;transition:none!important}}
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

const norm = (s: unknown) => String(s || '').trim().toLowerCase();

export default function DonorDashboard() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<Section>('Overview');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [search, setSearch] = useState('');
  const [itemName, setItemName] = useState('');
  const [customItem, setCustomItem] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState('pcs');
  // ---- edit donation ----
  const [editTarget, setEditTarget] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ itemName: '', customItem: '', quantity: '1', unit: 'pcs', condition: 'Good', pickupAddress: '', pickupDate: '' });
  const [condition, setCondition] = useState('Good');
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupDate, setPickupDate] = useState('');
  const [donations, setDonations] = useState<any[]>([]);
  const [profileName, setProfileName] = useState('');
  const [ngoRequests, setNgoRequests] = useState<any[]>([]);
  const [ngoLoading, setNgoLoading] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<any | null>(null);
  const [requestDonateQuantity, setRequestDonateQuantity] = useState('1');
  const [requestPickupAddress, setRequestPickupAddress] = useState('');
  const [requestPickupDate, setRequestPickupDate] = useState('');
  const [requestSearch, setRequestSearch] = useState('');
  const [requestCategory, setRequestCategory] = useState('All');
  const [now, setNow] = useState(new Date());
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [scanPreview, setScanPreview] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<any | null>(null);
  const [scanMode, setScanMode] = useState<'upload' | 'camera' | 'speech'>('upload');
  const [cameraActive, setCameraActive] = useState(false);
  const [speechActive, setSpeechActive] = useState(false);
  const [speechTranscript, setSpeechTranscript] = useState('');
  const [speechBusy, setSpeechBusy] = useState(false);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const speechRecognitionRef = useRef<any>(null);

  // ---- Matches panel state ----
  const [matchSearch, setMatchSearch] = useState('');
  const [matchFilter, setMatchFilter] = useState<'All' | 'To schedule' | 'Scheduled'>('All');
  const [scheduleTarget, setScheduleTarget] = useState<any | null>(null);
  const [schedAddress, setSchedAddress] = useState('');
  const [schedDate, setSchedDate] = useState('');
  const [schedTime, setSchedTime] = useState('10:00');
  const [schedNote, setSchedNote] = useState('');
  const [schedules, setSchedules] = useState<Record<string, any>>({});
  const [proofBusy, setProofBusy] = useState<string | null>(null); // "<scheduleId>:<kind>" while uploading

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' });
        if (!response.ok) throw new Error('Your session is missing or has expired. Please sign in again.');
        const data = await response.json();
        if (data.user?.role !== 'donor') throw new Error('This dashboard is available to donor accounts only.');
        if (active) { setUser(data.user); setProfileName(data.user.displayName || ''); }
      } catch (e) {
        if (active) setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Could not verify your session.' });
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);

  async function fetchDonations(silent = false) {
    try {
      const response = await fetch(`${API_BASE}/api/donations`, { credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not load your donations.');
      setDonations((Array.isArray(data.donations) ? data.donations : []).map((d: any) => ({ ...d, unit: getDonationUnit(d) })));
      setLastSync(new Date());
    } catch (e) { if (!silent) setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Could not load donations.' }); }
  }

  // Normalize phone values from the API so Matches can handle both the
  // current camelCase response and older/snake_case response shapes.
  function getNgoPhone(request: any): string {
    const candidates = [
      request?.ngoPhone,
      request?.ngo_phone,
      request?.phone,
      request?.contactPhone,
      request?.contact_phone,
      request?.ngo?.phone,
      request?.organization?.phone,
      request?.ngoDetails?.phone,
    ];
    const value = candidates.find((candidate) =>
      typeof candidate === 'string' && candidate.trim().length > 0
    );
    return typeof value === 'string' ? value.trim() : '';
  }

  async function loadNgoRequests(silent = false) {
    if (!silent) setNgoLoading(true);
    try {
      const response = await fetch(`${API_BASE}/api/donor/ngo-requests`, { credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not load NGO requests.');
      const requests = Array.isArray(data.requests) ? data.requests : [];
      // Keep the original API row intact while making the contact number
      // and unit available consistently to the cards.
      setNgoRequests(requests.map((request: any) => ({
        ...request,
        ngoPhone: getNgoPhone(request),
        unit: getUnit(request),
      })));
    } catch (e) { if (!silent) setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Could not load NGO requests.' }); }
    finally { if (!silent) setNgoLoading(false); }
  }

  // initial load + live refresh every 30s (donations and NGO requests, so matches stay current)
  useEffect(() => {
    if (!user) return;
    void fetchDonations();
    void loadNgoRequests(true);
    const t = setInterval(() => { void fetchDonations(true); void loadNgoRequests(true); }, 30000);
    return () => clearInterval(t);
  }, [user]);

  // ---- Matches: a donor donation and an NGO request for the same item (and same unit) ----
  const matches = useMemo(() => {
    const out: any[] = [];
    donations.forEach(d => {
      if (d.status === 'Rejected' || d.status === 'Completed') return;
      ngoRequests.forEach(r => {
        if (Number(r.remainingQuantity) <= 0) return;
        if (norm(d.itemName) !== norm(r.itemName)) return;
        // kg vs pcs jaisi alag units match nahi honi chahiye
        if (getUnit(d) !== getUnit(r)) return;
        const key = `${d.id}:${r.id}`;
        const saved = d.schedule && (!d.schedule.requestId || String(d.schedule.requestId) === String(r.id)) ? d.schedule : null;
        out.push({
          key, donation: d, request: r,
          unit: getUnit(d),
          matchedQty: Math.min(Number(d.quantity) || 0, Number(r.remainingQuantity) || 0),
          schedule: saved || schedules[key] || null,
        });
      });
    });
    return out;
  }, [donations, ngoRequests, schedules]);

  // Donor notifications are derived from pickup schedules returned with donations.
  // NGO confirmation/rejection is therefore reflected automatically on refresh.
  const pickupNotifications = useMemo(() => {
    return matches
      .filter((match: any) => match.schedule)
      .map((match: any) => {
        const schedule = match.schedule;
        const status = String(schedule.status || '').toLowerCase();
        // NGO marks a pickup completed by setting receivedAt; schedule.status stays Confirmed.
        const completed = Boolean(
          schedule.receivedAt ||
          schedule.received_at ||
          String(match.donation?.status || '').toLowerCase() === 'completed'
        );
        const confirmed = status === 'confirmed';
        const rejected = status === 'rejected';
        const title = completed
          ? 'Donation completed by NGO'
          : confirmed
            ? 'NGO confirmed your pickup'
            : rejected
              ? 'NGO declined your pickup'
              : 'Pickup request sent to NGO';
        // Keep notification formatting independent of render-local helpers declared
        // later in the component (avoids a temporal-dead-zone crash on first render).
        const pickupDateLabel = (() => {
          if (!schedule.pickupDate) return 'Date pending';
          const dateValue = String(schedule.pickupDate);
          const parsedDate = new Date(dateValue.length === 10 ? `${dateValue}T00:00:00` : dateValue);
          return Number.isNaN(parsedDate.getTime())
            ? 'Date pending'
            : parsedDate.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
        })();
        const pickupTimeLabel = (() => {
          if (!schedule.pickupTime) return '';
          const timeValue = String(schedule.pickupTime);
          const [hours, minutes] = timeValue.split(':').map(Number);
          if (Number.isNaN(hours)) return ` at ${timeValue}`;
          const parsedTime = new Date();
          parsedTime.setHours(hours, minutes || 0, 0, 0);
          return ` at ${parsedTime.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
        })();
        const message = `${match.request?.ngoName || 'NGO'} · ${match.donation?.itemName || match.request?.itemName || 'Donation'} (${fmtQty(match.matchedQty, getUnit(match.donation))}) · ${completed ? 'Marked received' : `${pickupDateLabel}${pickupTimeLabel}`}`;
        return {
          id: `${match.key}:${schedule.id || schedule.status || schedule.sentAt || ''}:${completed ? 'completed' : ''}`,
          title,
          message,
          status: completed ? 'completed' : confirmed ? 'confirmed' : rejected ? 'rejected' : 'pending',
          createdAt: schedule.receivedAt || schedule.received_at || schedule.updatedAt || schedule.confirmedAt || schedule.sentAt || match.donation?.updatedAt || match.donation?.createdAt || '',
        };
      })
      .sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }, [matches]);

  // Pickups the NGO confirmed: these get the delivery proof upload (until the NGO marks them received).
  const deliveries = useMemo(() => donations.filter(d => d.schedule?.status === 'Confirmed'), [donations]);
  const awaitingProofCount = deliveries.filter(d => !d.schedule.receivedAt && (d.schedule.proofs || []).length === 0).length;
  const matchCount = matches.length;
  const unscheduledCount = matches.filter(m => !m.schedule || m.schedule.status === 'Rejected').length;

  const visibleMatches = useMemo(() => matches.filter(m => {
    const text = `${m.donation.itemName} ${m.request.ngoName || ''} ${m.request.location || ''}`.toLowerCase();
    const needs = !m.schedule || m.schedule.status === 'Rejected';
    const okFilter = matchFilter === 'All' || (matchFilter === 'Scheduled' ? !needs : needs);
    return okFilter && text.includes(matchSearch.trim().toLowerCase());
  }), [matches, matchSearch, matchFilter]);

  const nav: { label: Section; icon: React.ElementType; badge?: number }[] = [
    { label: 'Overview', icon: LayoutDashboard }, { label: 'Donate Items', icon: PackagePlus },
    { label: 'AI Item Scanner', icon: ScanLine }, { label: 'My Donations', icon: History },
    { label: 'NGO Requests', icon: HeartHandshake }, { label: 'Matches', icon: GitMerge, badge: matchCount },
    { label: 'Delivery Proof', icon: Camera, badge: awaitingProofCount },
    { label: 'Profile & Settings', icon: UserRound },
  ];

  const visibleDonations = useMemo(() => donations.filter(d => `${d.itemName} ${d.type} ${d.status}`.toLowerCase().includes(search.toLowerCase())), [donations, search]);

  // ---- real analytics from donations ----
  const analytics = useMemo(() => {
    const months: { label: string; key: string; count: number; qty: number }[] = [];
    const base = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      months.push({ label: d.toLocaleString('en-IN', { month: 'short' }), key: `${d.getFullYear()}-${d.getMonth()}`, count: 0, qty: 0 });
    }
    const cats: Record<string, number> = {}; const status: Record<string, number> = {};
    donations.forEach(d => {
      const raw = d.createdAt || d.pickupDate; const dt = raw ? new Date(raw) : null;
      if (dt && !isNaN(+dt)) { const m = months.find(x => x.key === `${dt.getFullYear()}-${dt.getMonth()}`); if (m) { m.count += 1; m.qty += Number(d.quantity) || 0; } }
      const c = d.type || d.category || 'Other'; cats[c] = (cats[c] || 0) + 1;
      status[d.status || 'Pending'] = (status[d.status || 'Pending'] || 0) + 1;
    });
    return { months, cats, status };
  }, [donations]);

  const pending = donations.filter(d => d.status === 'Pending').length;
  const completed = donations.filter(d => d.status === 'Completed').length;
  const spark = analytics.months.map(m => m.count);

  useEffect(() => { if (user && section === 'NGO Requests') void loadNgoRequests(); }, [user, section]);

  const filteredNgoRequests = useMemo(() => ngoRequests.filter(r => {
    const text = `${r.itemName || ''} ${r.category || ''} ${r.ngoName || ''} ${r.location || ''}`.toLowerCase();
    return (requestCategory === 'All' || r.category === requestCategory) && text.includes(requestSearch.trim().toLowerCase());
  }), [ngoRequests, requestCategory, requestSearch]);

  async function submitNgoNeedDonation(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRequest) return;
    const qty = Number(requestDonateQuantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > Number(selectedRequest.remainingQuantity)) { setNotice({ type: 'error', text: `Enter a quantity between 1 and ${selectedRequest.remainingQuantity}.` }); return; }
    if (requestPickupAddress.trim().length < 5 || !requestPickupDate) { setNotice({ type: 'error', text: 'Enter your pickup address and preferred pickup date.' }); return; }
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donor/ngo-requests/${encodeURIComponent(selectedRequest.id)}/donate`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity: qty, unit: getUnit(selectedRequest), pickupAddress: requestPickupAddress.trim(), pickupDate: requestPickupDate }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not submit this donation.');
      const needDonationId = data.donation?.id ?? data.id ?? data.donationId;
      if (needDonationId != null) saveUnit(`d:${needDonationId}`, getUnit(selectedRequest));
      setSelectedRequest(null); setRequestDonateQuantity('1'); setRequestPickupAddress(''); setRequestPickupDate('');
      await Promise.all([loadNgoRequests(), fetchDonations(true)]);
      setNotice({ type: 'success', text: data.message || 'Donation pledged successfully. It is awaiting review.' });
    } catch (e) { setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Donation could not be submitted.' }); }
    finally { setBusy(false); }
  }

  // ---- schedule a pickup for a match; the request is sent to the NGO ----
  function openSchedule(m: any) {
    setScheduleTarget(m);
    setSchedAddress(m.schedule?.pickupAddress || m.donation.pickupAddress || '');
    setSchedDate(m.schedule?.pickupDate || (m.donation.pickupDate ? String(m.donation.pickupDate).slice(0, 10) : ''));
    setSchedTime(m.schedule?.pickupTime || '10:00');
    setSchedNote(m.schedule?.note || '');
  }

  async function submitSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!scheduleTarget) return;
    if (schedAddress.trim().length < 5) { setNotice({ type: 'error', text: 'Enter a pickup location of at least 5 characters (street, city, pincode).' }); return; }
    if (!schedDate || !schedTime) { setNotice({ type: 'error', text: 'Choose a pickup date and time.' }); return; }
    const payload = {
      donationId: scheduleTarget.donation.id, requestId: scheduleTarget.request.id,
      pickupAddress: schedAddress.trim(), pickupDate: schedDate, pickupTime: schedTime, note: schedNote.trim(),
    };
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donor/matches/schedule`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not send the pickup schedule to the NGO.');
      setSchedules(s => ({ ...s, [scheduleTarget.key]: { ...payload, status: data.schedule?.status || 'Sent to NGO', sentAt: new Date().toISOString() } }));
      setScheduleTarget(null);
      void fetchDonations(true);
      setNotice({ type: 'success', text: data.message || 'Pickup schedule sent. The NGO has received your request.' });
    } catch (err) { setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Could not send the pickup schedule.' }); }
    finally { setBusy(false); }
  }

  async function resizeToDataUrl(file: File, max = 1024): Promise<string> {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  }

  async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { setNotice({ type: 'error', text: 'Please choose an image file (JPG, PNG or WebP).' }); return; }
    setScanResult(null); setScanBusy(true); setNotice(null);
    try {
      const dataUrl = await resizeToDataUrl(file);
      setScanPreview(dataUrl);
      const r = await fetch(`${API_BASE}/api/scan`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl }), signal: AbortSignal.timeout(45000) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || 'Could not analyze this image.');
      setScanResult(d.result);
    } catch (err) {
      const timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
      setNotice({ type: 'error', text: timedOut ? 'The scan took too long. Check that the backend is running, then try again.' : err instanceof Error ? err.message : 'Could not analyze this image.' });
    }
    finally { setScanBusy(false); }
  }

  async function startCamera() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is not supported in this browser.');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      cameraStreamRef.current = stream;
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = stream;
        await cameraVideoRef.current.play();
      }
      setCameraActive(true);
      setScanMode('camera');
      setNotice(null);
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not start the camera. Please allow camera permission.' });
    }
  }

  function stopCamera() {
    cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    cameraStreamRef.current = null;
    if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null;
    setCameraActive(false);
  }

  async function captureCameraFrame() {
    const video = cameraVideoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setNotice({ type: 'error', text: 'Camera is not ready yet. Please wait and try again.' });
      return;
    }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1024 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/jpeg', 0.86);
    setScanPreview(image);
    setScanResult(null);
    setScanBusy(true);
    setNotice(null);
    stopCamera();
    try {
      const response = await fetch(`${API_BASE}/api/scan`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }), signal: AbortSignal.timeout(45000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not analyze the captured image.');
      setScanResult(data.result);
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not analyze the captured image.' });
    } finally { setScanBusy(false); }
  }

  function startSpeechRecognition() {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setNotice({ type: 'error', text: 'Speech recognition is not supported in this browser. Please use Chrome or Edge.' });
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event: any) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript + ' ';
      setSpeechTranscript(transcript.trim());
    };
    recognition.onerror = (event: any) => {
      setSpeechActive(false);
      setNotice({ type: 'error', text: event.error === 'not-allowed' ? 'Microphone permission was denied.' : 'Speech recognition stopped. Please try again.' });
    };
    recognition.onend = () => setSpeechActive(false);
    speechRecognitionRef.current = recognition;
    try { recognition.start(); setSpeechActive(true); setScanMode('speech'); setNotice(null); }
    catch { setNotice({ type: 'error', text: 'Speech recognition could not start. Please try again.' }); }
  }

  function stopSpeechRecognition() {
    try { speechRecognitionRef.current?.stop(); } catch { /* already stopped */ }
    setSpeechActive(false);
  }

  async function processSpeechDonation() {
    const transcript = speechTranscript.trim();
    if (transcript.length < 4) {
      setNotice({ type: 'error', text: 'Please speak your donation details first.' });
      return;
    }
    setSpeechBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/scan/speech`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript }), signal: AbortSignal.timeout(45000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not understand the donation details.');
      const result = data.result;
      setScanResult(result);
      setScanPreview(null);
      applyScanResultToDonation(result);
      setNotice({ type: 'success', text: 'Voice details understood and filled into the donation form. Review the details and complete pickup information.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not process speech.' });
    } finally { setSpeechBusy(false); }
  }

  function applyScanResultToDonation(result: any) {
    const known = ITEM_TO_CATEGORY[result.itemName];
    if (known) { setItemName(result.itemName); setCustomItem(''); }
    else { setItemName('Others'); setCustomItem(result.customName || result.itemName || ''); }
    if (['New', 'Like new', 'Good', 'Fair'].includes(result.condition)) setCondition(result.condition);
    setQuantity(String(Math.max(1, Math.min(10000, Math.round(Number(result.quantity) || 1)))));
    setUnit(result.unit && UNITS.includes(result.unit) ? result.unit : unitFor(result.itemName));
    if (result.pickupAddress) setPickupAddress(String(result.pickupAddress).slice(0, 300));
    if (result.pickupDate) setPickupDate(result.pickupDate);
    setSection('Donate Items');
  }

  useEffect(() => () => {
    cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    try { speechRecognitionRef.current?.stop(); } catch { /* cleanup */ }
  }, []);

  function useScanResult() {
    if (!scanResult) return;
    applyScanResultToDonation(scanResult);
    setNotice({ type: 'info', text: 'Item details filled from your scan. The quantity is an AI estimate, so please check it. Then add the pickup address and date.' });
  }

  // Upload a pickup/delivery photo for a confirmed pickup. The NGO sees it on its Matched Donations page.
  async function uploadProof(scheduleId: string, kind: 'Pickup' | 'Delivered', e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { setNotice({ type: 'error', text: 'Please choose a photo (JPG, PNG or WebP).' }); return; }
    setProofBusy(`${scheduleId}:${kind}`); setNotice(null);
    try {
      const image = await resizeToDataUrl(file, 1280);
      const response = await fetch(`${API_BASE}/api/donor/matches/${encodeURIComponent(scheduleId)}/proofs`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, image }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not upload this photo.');
      await fetchDonations(true);
      setNotice({ type: 'success', text: data.message || 'Photo uploaded.' });
    } catch (err) { setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Could not upload this photo.' }); }
    finally { setProofBusy(null); }
  }

  async function deleteProof(proofId: string) {
    if (!window.confirm('Remove this photo?')) return;
    setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donor/proofs/${encodeURIComponent(proofId)}`, { method: 'DELETE', credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not remove this photo.');
      await fetchDonations(true);
    } catch (err) { setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Could not remove this photo.' }); }
  }

  // Sirf Pending donation (jiska pickup schedule nahi bana) edit/delete ho sakti hai.
  const canModify = (d: any) => d.status === 'Pending' && !d.schedule;

  function openEdit(d: any) {
    const known = !!ITEM_TO_CATEGORY[d.itemName];
    setEditForm({
      itemName: known ? d.itemName : 'Others',
      customItem: known ? '' : d.itemName || '',
      quantity: String(d.quantity ?? 1),
      unit: getUnit(d),
      condition: ['New', 'Like new', 'Good', 'Fair'].includes(d.condition) ? d.condition : 'Good',
      pickupAddress: d.pickupAddress || '',
      pickupDate: d.pickupDate ? String(d.pickupDate).slice(0, 10) : '',
    });
    setEditTarget(d);
  }

  async function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    const isOther = editForm.itemName === 'Others';
    const finalName = isOther ? editForm.customItem.trim() : editForm.itemName;
    if (!finalName) { setNotice({ type: 'error', text: 'Please choose or type the item name.' }); return; }
    const qtyNum = Number(editForm.quantity);
    if (!Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 10000) { setNotice({ type: 'error', text: 'Quantity must be a whole number between 1 and 10000.' }); return; }
    if (editForm.pickupAddress.trim().length < 5) { setNotice({ type: 'error', text: 'Pickup address must be at least 5 characters.' }); return; }
    if (!editForm.pickupDate) { setNotice({ type: 'error', text: 'Choose a pickup date.' }); return; }
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donations/${encodeURIComponent(editTarget.id)}`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: finalName, category: isOther ? 'Other' : ITEM_TO_CATEGORY[editForm.itemName], quantity: qtyNum, unit: editForm.unit,
          condition: editForm.condition, pickupAddress: editForm.pickupAddress.trim(), pickupDate: editForm.pickupDate,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not update this donation.');
      saveUnit(`d:${editTarget.id}`, editForm.unit);
      setEditTarget(null);
      await fetchDonations(true);
      setNotice({ type: 'success', text: data.message || 'Donation updated.' });
    } catch (err) { setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Could not update this donation.' }); }
    finally { setBusy(false); }
  }

  async function deleteDonation(d: any) {
    if (!window.confirm(`Delete your donation of ${d.itemName} (${fmtQty(d.quantity, getUnit(d))})? This cannot be undone.`)) return;
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donations/${encodeURIComponent(d.id)}`, { method: 'DELETE', credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not delete this donation.');
      removeUnit(`d:${d.id}`);
      await fetchDonations(true);
      setNotice({ type: 'success', text: data.message || 'Donation deleted.' });
    } catch (err) { setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Could not delete this donation.' }); }
    finally { setBusy(false); }
  }

  async function logout() {
    try { await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', credentials: 'include' }); }
    finally { window.location.href = '/'; }
  }

  async function submitDonation(e: React.FormEvent) {
    e.preventDefault();
    const isOther = itemName === 'Others';
    const finalName = isOther ? customItem.trim() : itemName;
    if (!finalName || !pickupAddress.trim() || !pickupDate) { setNotice({ type: 'error', text: isOther && !customItem.trim() ? 'Please type the name of your item.' : 'Please choose an item, pickup address and preferred date.' }); return; }
    if (pickupAddress.trim().length < 5) { setNotice({ type: 'error', text: 'Pickup address is too short. Enter at least 5 characters, for example: street, city, pincode.' }); return; }
    const qtyNum = Number(quantity);
    if (!Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 10000) { setNotice({ type: 'error', text: 'Quantity must be a whole number between 1 and 10000.' }); return; }
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(`${API_BASE}/api/donations`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemName: finalName, category: isOther ? 'Other' : ITEM_TO_CATEGORY[itemName], quantity: Number(quantity), unit, condition, pickupAddress: pickupAddress.trim(), pickupDate }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const details = data.errors ? Object.entries(data.errors).map(([f, m]) => `${f}: ${(m as string[]).join(', ')}`).join(' | ') : '';
        throw new Error(`${data.message || 'Donation could not be saved.'}${details ? ' (' + details + ')' : ''}`);
      }
      const newDonationId = data.donation?.id ?? data.id ?? data.donationId;
      if (newDonationId != null) saveUnit(`d:${newDonationId}`, unit);
      await fetchDonations(true);
      setItemName(''); setCustomItem(''); setQuantity('1'); setUnit('pcs'); setCondition('Good'); setPickupAddress(''); setPickupDate('');
      setNotice({ type: 'success', text: data.message || 'Donation saved successfully.' });
      setSection('My Donations');
    } catch (e) { setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Donation could not be saved.' }); }
    finally { setBusy(false); }
  }

  if (loading) return <div className="dd grid min-h-screen place-items-center"><style>{CSS}</style><div className="text-center"><div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[#F26B1D]/25 border-t-[#F26B1D]" /><p className="text-sm text-[#5B6779]">Verifying your donor session…</p></div></div>;

  // ---- chart geometry ----
  const W = 600, H = 200, PX = 36, PY = 20;
  const maxC = Math.max(4, ...analytics.months.map(m => m.count));
  const xy = analytics.months.map((m, i) => [PX + (i * (W - PX - 14)) / 5, H - 28 - (m.count / maxC) * (H - 28 - PY)] as const);
  const linePath = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const areaPath = `${linePath} L${xy[5][0]} ${H - 28} L${xy[0][0]} ${H - 28} Z`;
  const catEntries = Object.entries(analytics.cats);
  const total = donations.length || 1; let acc = 0; const R = 52, C = 2 * Math.PI * R;
  const stages = ['Pending', 'Approved', 'Scheduled', 'Completed'];

  const fmtDate = (v?: string) => { if (!v) return '—'; const d = new Date(String(v).length === 10 ? `${v}T00:00:00` : v); return isNaN(+d) ? '—' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); };
  const fmtTime = (v?: string) => { if (!v) return '—'; const [h, m] = v.split(':').map(Number); if (isNaN(h)) return v; const d = new Date(); d.setHours(h, m || 0); return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); };

  return <div className="dd h-screen min-h-0 overflow-hidden">
    <style>{CSS}</style>
    <div className="flex h-screen min-h-0 overflow-hidden">
      {mobileMenu && <button aria-label="Close menu" onClick={() => setMobileMenu(false)} className="fixed inset-0 z-30 bg-black/50 lg:hidden" />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col bg-[#0E1726] text-slate-300 transition-transform lg:static lg:translate-x-0 ${mobileMenu ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-[72px] items-center justify-between border-b border-white/10 px-5">
          <button onClick={() => setSection('Overview')} className="flex items-center gap-3 text-left"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#F26B1D] text-white"><Boxes size={19} /></span><span><b className="dh block text-[16px] leading-none text-white">AI-Bridge</b><small className="text-[11px] text-slate-400">Donor workspace</small></span></button>
          <button onClick={() => setMobileMenu(false)} className="lg:hidden"><X size={19} /></button>
        </div>
        <nav className="flex-1 space-y-1 px-3 py-5">{nav.map(n => { const on = section === n.label; return <button key={n.label} onClick={() => { setSection(n.label); setMobileMenu(false); setNotice(null); }} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium transition ${on ? 'bg-white/10 text-white shadow-[inset_3px_0_0_#F26B1D]' : 'hover:bg-white/5 hover:text-white'}`}><n.icon size={17} /><span className="flex-1">{n.label}</span>{!!n.badge && <span className="rounded-full bg-[#F26B1D] px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums">{n.badge}</span>}{on && <ChevronRight size={14} />}</button>; })}</nav>
        <div className="border-t border-white/10 p-4">
          <div className="mb-3 rounded-lg bg-white/5 p-3"><div className="flex items-center gap-2 text-xs text-white"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" />System online</div><p className="mt-1 text-[11px] text-slate-400">{lastSync ? `Synced ${lastSync.toLocaleTimeString('en-IN')}` : 'Syncing…'}</p></div>
          <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition hover:bg-red-500/10 hover:text-red-300"><LogOut size={17} /> Sign out</button>
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-[#D9DFE7] bg-white/90 px-4 backdrop-blur sm:px-7">
          <div className="flex items-center gap-3"><button onClick={() => setMobileMenu(true)} className="rounded-lg p-2 hover:bg-slate-100 lg:hidden"><Menu size={20} /></button><div><p className="text-[11px] text-[#5B6779]">Donor portal</p><h1 className="dh text-xl font-bold">{section}</h1></div></div>
          <div className="flex items-center gap-3">
            <span className="hidden text-right text-[11px] leading-4 text-[#5B6779] md:block"><b className="dh block text-sm tabular-nums text-[#0E1726]">{now.toLocaleTimeString('en-IN')}</b>{now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            <span className="hidden items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 sm:inline-flex"><ShieldCheck size={13} /> Secure session</span>
            <button
              type="button"
              aria-label="Refresh dashboard"
              title="Refresh dashboard"
              onClick={() => window.location.reload()}
              className="rounded-lg border border-[#D9DFE7] p-2.5 hover:bg-slate-50"
            >
              <RefreshCw size={17} />
            </button>
            <div className="relative">
              <button
                type="button"
                aria-label="Open notifications"
                aria-expanded={notificationOpen}
                onClick={() => setNotificationOpen((open) => !open)}
                className="relative rounded-lg border border-[#D9DFE7] p-2.5 hover:bg-slate-50"
              >
                <Bell size={17} />
                {pickupNotifications.length > 0 && <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-[#F26B1D]" />}
              </button>
              {notificationOpen && (
                <div className="absolute right-0 top-12 z-50 w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-[#D9DFE7] bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-[#D9DFE7] px-4 py-3">
                    <div>
                      <p className="dh text-sm font-bold text-[#0E1726]">Notifications</p>
                      <p className="text-xs text-[#5B6779]">NGO pickup updates</p>
                    </div>
                    <button type="button" onClick={() => setNotificationOpen(false)} aria-label="Close notifications" className="rounded-md p-1.5 hover:bg-slate-100"><X size={16} /></button>
                  </div>
                  <div className="max-h-[360px] overflow-y-auto">
                    {pickupNotifications.length === 0 ? (
                      <div className="px-4 py-8 text-center">
                        <Bell size={22} className="mx-auto mb-2 text-slate-400" />
                        <p className="text-sm font-semibold text-[#0E1726]">No pickup updates yet</p>
                        <p className="mt-1 text-xs text-[#5B6779]">When an NGO confirms or responds to a pickup, it will appear here.</p>
                      </div>
                    ) : pickupNotifications.map((item: any) => (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => { setSection('Matches'); setNotificationOpen(false); setNotice({ type: 'info', text: item.title + ': ' + item.message }); }}
                        className="flex w-full gap-3 border-b border-[#EEF1F5] px-4 py-3 text-left transition hover:bg-slate-50"
                      >
                        <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full ${item.status === 'confirmed' ? 'bg-emerald-50 text-emerald-700' : item.status === 'rejected' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>
                          <CheckCircle2 size={16} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[#0E1726]">{item.title}</span>
                          <span className="mt-1 block text-xs leading-5 text-[#5B6779]">{item.message}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-[#0E1726] text-xs font-bold text-white">{(user?.displayName || 'D').slice(0, 1).toUpperCase()}</div>
          </div>
        </header>

        <div className="w-full min-w-0 max-w-none p-3 sm:p-5 xl:p-6">
          {notice && <div role="status" className={`mb-5 flex items-start gap-3 rounded-lg border p-3.5 text-sm ${notice.type === 'error' ? 'border-red-200 bg-red-50 text-red-700' : notice.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-sky-200 bg-sky-50 text-sky-700'}`}><CircleHelp size={17} className="mt-0.5 shrink-0" /><span className="flex-1">{notice.text}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={16} /></button></div>}

          {section === 'Overview' && <>
            <section className="grid-bg relative overflow-hidden rounded-xl bg-[#0E1726] p-6 text-white sm:p-9">
              <div className="scan" />
              <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
                <div className="max-w-xl"><p className="inline-flex items-center gap-2 text-xs text-slate-300"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" /> Live donation feed</p>
                  <h2 className="dh mt-3 text-3xl font-bold leading-tight sm:text-4xl">Welcome back, {user?.displayName?.split(' ')[0] || 'Donor'}.</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-300">{donations.length > 0 ? `You have pledged ${donations.length} donation(s) so far. ` : ''}Unused essentials can become someone else's opportunity.</p>
                  <div className="mt-6 flex flex-wrap gap-3"><button onClick={() => setSection('Donate Items')} className="btn inline-flex items-center gap-2 px-5 py-3 text-sm"><PackagePlus size={17} /> Start a donation</button><button onClick={() => setSection('NGO Requests')} className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-5 py-3 text-sm font-semibold hover:bg-white/10"><HeartHandshake size={17} /> Browse NGO needs</button>{matchCount > 0 && <button onClick={() => setSection('Matches')} className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-5 py-3 text-sm font-semibold hover:bg-white/10"><GitMerge size={17} /> {matchCount} match{matchCount > 1 ? 'es' : ''}</button>}</div></div>
                <div className="grid grid-cols-2 gap-3 text-sm sm:w-[320px]">{[['Items pledged', donations.length], ['Open pledges', pending]].map(([l, v]) => <div key={l as string} className="rounded-lg border border-white/10 bg-white/5 p-3"><p className="text-[11px] text-slate-400">{l}</p><p className="dh text-2xl font-bold tabular-nums">{v}</p></div>)}</div>
              </div>
            </section>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Total donations" value={donations.length} hint="All contributions" icon={PackagePlus} color="#F26B1D" series={spark} />
              <Kpi label="Awaiting pickup" value={pending} hint="Pickup to be arranged" icon={Truck} color="#F59E0B" series={spark} />
              <Kpi label="Completed" value={completed} hint="Successfully delivered" icon={CheckCircle2} color="#0F9D8A" series={spark} />
              <Kpi label="Impact points" value={completed * 25} hint="25 per completed" icon={Leaf} color="#2F5BEA" series={spark} />
            </div>

            <div className="mt-5 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
              <section className="panel p-5">
                <div className="flex items-start justify-between"><div><h3 className="dh text-lg font-bold">Donation activity</h3><p className="text-xs text-[#5B6779]">Donations per month, last 6 months</p></div><span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700"><Activity size={13} /> Live</span></div>
                <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Donations per month" className="mt-3 h-[220px] w-full">
                  <defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F26B1D" stopOpacity=".28" /><stop offset="1" stopColor="#F26B1D" stopOpacity="0" /></linearGradient></defs>
                  {[0, 1, 2, 3].map(i => { const y = PY + (i * (H - 28 - PY)) / 3; return <g key={i}><line x1={PX} x2={W - 8} y1={y} y2={y} stroke="#E4E9F0" strokeDasharray="3 5" /><text x={PX - 8} y={y + 3} textAnchor="end" fontSize="10" fill="#8A96A8">{Math.round(maxC * (1 - i / 3))}</text></g>; })}
                  {analytics.months.map((m, i) => <rect key={m.key} x={xy[i][0] - 11} y={xy[i][1]} width="22" height={H - 28 - xy[i][1]} rx="3" fill="#0E1726" opacity=".07" className="bar-anim" style={{ animationDelay: `${i * 90}ms` }} />)}
                  <path d={areaPath} fill="url(#ar)" />
                  <path d={linePath} fill="none" stroke="#F26B1D" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="line-anim" style={{ ['--len' as any]: 900 }} />
                  {xy.map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="4.5" fill="#fff" stroke="#F26B1D" strokeWidth="2.5"><title>{`${analytics.months[i].label}: ${analytics.months[i].count} donation(s)`}</title></circle><text x={x} y={H - 8} textAnchor="middle" fontSize="10" fill="#5B6779">{analytics.months[i].label}</text></g>)}
                </svg>
                {donations.length > 0 && !donations.some(d => d.createdAt || d.pickupDate) && <p className="text-[11px] text-[#5B6779]">Monthly trend needs a date on each donation (createdAt) from the API.</p>}
              </section>

              <section className="panel p-5">
                <h3 className="dh text-lg font-bold">Donation categories</h3><p className="text-xs text-[#5B6779]">Share of your donations</p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-6">
                  <svg viewBox="0 0 140 140" className="h-36 w-36 -rotate-90"><circle cx="70" cy="70" r={R} fill="none" stroke="#EDF0F4" strokeWidth="18" />
                    {catEntries.map(([c, n]) => { const len = (n / total) * C; const el = <circle key={c} cx="70" cy="70" r={R} fill="none" stroke={CAT_COLORS[c] || '#94A3B8'} strokeWidth="18" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} className="line-anim" style={{ ['--len' as any]: len }} />; acc += len; return el; })}
                    <text x="70" y="70" transform="rotate(90 70 70)" textAnchor="middle" dominantBaseline="middle" fontSize="24" fontWeight="700" fill="#0E1726">{donations.length}</text></svg>
                  <div className="space-y-2 text-xs">{(catEntries.length ? catEntries : Object.keys(CAT_COLORS).map(c => [c, 0] as [string, number])).map(([c, n]) => <div key={c} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: CAT_COLORS[c] || '#94A3B8' }} /><span className="w-20">{c}</span><b className="tabular-nums">{n}</b></div>)}</div>
                </div>
              </section>

              <section className="panel p-5">
                <h3 className="dh text-lg font-bold">Delivery pipeline</h3><p className="text-xs text-[#5B6779]">Where your donations are right now</p>
                <div className="mt-4 space-y-4">{stages.map(s => { const n = analytics.status[s] || 0; return <div key={s}><div className="mb-1 flex justify-between text-xs"><span className="font-medium">{s}</span><b className="tabular-nums">{n}</b></div><div className="h-2 overflow-hidden rounded-full bg-[#EDF0F4]"><div className="h-full rounded-full transition-all duration-1000" style={{ width: `${(n / total) * 100}%`, background: STATUS_COLORS[s] }} /></div></div>; })}</div>
              </section>

              <section className="panel p-5">
                <div className="flex items-center justify-between"><div><h3 className="dh text-lg font-bold">Recent donations</h3><p className="text-xs text-[#5B6779]">Latest activity</p></div><button onClick={() => setSection('My Donations')} className="text-xs font-semibold text-[#F26B1D]">View all <ArrowUpRight size={13} className="inline" /></button></div>
                {donations.length === 0 ? <div className="my-6 rounded-lg border border-dashed border-[#D9DFE7] p-8 text-center"><PackagePlus size={24} className="mx-auto text-[#F26B1D]" /><p className="mt-3 text-sm font-semibold">No donations yet</p><button onClick={() => setSection('Donate Items')} className="mt-2 text-xs font-bold text-[#F26B1D]">Make your first donation</button></div>
                  : <div className="mt-4 space-y-2.5">{donations.slice(0, 4).map((d, i) => <div key={d.id || i} className="flex items-center gap-3 rounded-lg border border-[#E4E9F0] p-3"><span className="h-9 w-1 rounded-full" style={{ background: CAT_COLORS[d.type] || '#94A3B8' }} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{d.itemName}</p><p className="text-xs text-[#5B6779]">{d.type} · {fmtQty(d.quantity, getUnit(d))}</p></div><span className="rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: `${STATUS_COLORS[d.status] || '#94A3B8'}1F`, color: STATUS_COLORS[d.status] || '#5B6779' }}>{d.status}</span></div>)}</div>}
              </section>
            </div>
          </>}

          {section === 'Donate Items' && <section className="panel w-full max-w-none p-4 sm:p-6 lg:p-8">
            <h2 className="dh text-2xl font-bold">Donate items</h2><p className="mt-1 text-sm text-[#5B6779]">Choose what you are donating and when we can pick it up.</p>
            <form onSubmit={submitDonation} className="mt-6 space-y-5">
              <div><label className="mb-1.5 block text-xs font-semibold">Category of donation</label>
                <select required value={itemName} onChange={e => { setItemName(e.target.value); setUnit(unitFor(e.target.value)); }} className="field">
                  <option value="">Select an item (50 available)</option>
                  {Object.entries(ITEM_GROUPS).map(([g, items]) => <optgroup key={g} label={g}>{items.map(i => <option key={i} value={i}>{i}</option>)}</optgroup>)}
                  <option value="Others">Others</option>
                </select></div>
              {itemName === 'Others' && <div><label className="mb-1.5 block text-xs font-semibold">Item name</label><input value={customItem} onChange={e => setCustomItem(e.target.value)} maxLength={80} placeholder="Type the item you want to donate" className="field" /></div>}
              <div className="grid gap-4 sm:grid-cols-3">
                <div><label className="mb-1.5 block text-xs font-semibold">Quantity</label>
                  <input type="number" min="1" max="10000" value={quantity} onChange={e => setQuantity(e.target.value)} className="field" /></div>
                <div><label className="mb-1.5 block text-xs font-semibold">Unit</label>
                  <select value={unit} onChange={e => setUnit(e.target.value)} className="field">{UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select></div>
                <div><label className="mb-1.5 block text-xs font-semibold">Condition</label>
                  <select value={condition} onChange={e => setCondition(e.target.value)} className="field"><option>New</option><option>Like new</option><option>Good</option><option>Fair</option></select></div>
              </div>
              <div><label className="mb-1.5 block text-xs font-semibold">Pickup address</label><input value={pickupAddress} onChange={e => setPickupAddress(e.target.value)} minLength={5} maxLength={300} placeholder="Street, city, pincode (min 5 characters)" className="field" /></div>
              <div><label className="mb-1.5 block text-xs font-semibold">Preferred pickup date</label><input type="date" min={new Date().toISOString().slice(0, 10)} value={pickupDate} onChange={e => setPickupDate(e.target.value)} className="field" /></div>
              <button disabled={busy} className="btn flex w-full items-center justify-center gap-2 px-5 py-3.5 text-sm"><PackagePlus size={17} /> {busy ? 'Saving donation…' : 'Submit donation'}</button>
              <p className="text-[11px] text-[#5B6779]">Items must be clean, safe and not expired. Your donation starts with Pending status.</p>
            </form>
          </section>}

          {section === 'AI Item Scanner' && <section className="panel w-full max-w-none overflow-hidden">
            <div className="grid-bg bg-[#0E1726] px-6 py-8 text-center text-white sm:px-10">
              <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/5 text-[#F26B1D]"><ScanLine size={27} /></span>
              <h2 className="dh mt-4 text-2xl font-bold">AI Donation Intelligence</h2>
              <p className="mx-auto mt-2 max-w-xl text-sm text-slate-300">Identify an item with a photo, capture it live, or describe your donation by voice. AI will prepare the donation details for you.</p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {(['upload','camera','speech'] as const).map((mode) => <button key={mode} onClick={() => { setScanMode(mode); if (mode !== 'camera') stopCamera(); if (mode !== 'speech') stopSpeechRecognition(); }} className={`rounded-lg border px-4 py-2.5 text-xs font-semibold capitalize transition ${scanMode === mode ? 'border-[#F26B1D] bg-[#F26B1D] text-white' : 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'}`}>{mode === 'upload' ? '1 · Image upload' : mode === 'camera' ? '2 · Live capture' : '3 · Speech assistant'}</button>)}
              </div>
            </div>
            <div className="p-5 sm:p-8">
              {scanMode === 'upload' && <div className="grid gap-5 md:grid-cols-2">
                <label className="flex min-h-64 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#D9DFE7] bg-[#F8FAFC] p-8 text-center transition hover:border-[#F26B1D] hover:bg-orange-50/30">
                  <span className="grid h-14 w-14 place-items-center rounded-xl bg-white text-[#F26B1D] shadow-sm"><Camera size={25}/></span><span className="mt-4 text-sm font-bold">Upload item image</span><span className="mt-2 text-xs leading-5 text-[#5B6779]">Choose a clear JPG, PNG or WebP photo. AI analyzes the item and estimates its quantity.</span>
                  <input type="file" accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" onChange={onPickImage}/>
                </label>
                <div className="rounded-2xl border border-[#D9DFE7] bg-[#F8FAFC] p-4">
                  {scanPreview ? <img src={scanPreview} alt="Donation scan preview" className="h-64 w-full rounded-xl object-contain bg-slate-100"/> : <div className="grid h-64 place-items-center text-center text-[#5B6779]"><div><ScanLine size={34} className="mx-auto opacity-50"/><p className="mt-3 text-xs">Your selected image preview appears here</p></div></div>}
                </div>
              </div>}
              {scanMode === 'camera' && <div className="mx-auto max-w-2xl">
                <div className="relative overflow-hidden rounded-2xl bg-[#0E1726]">
                  <video ref={cameraVideoRef} autoPlay muted playsInline className="aspect-video w-full object-cover"/>
                  {!cameraActive && <div className="absolute inset-0 grid place-items-center text-center text-white"><div><Camera size={35} className="mx-auto text-[#F26B1D]"/><p className="mt-3 text-sm">Camera is not active</p></div></div>}
                  {cameraActive && <div className="pointer-events-none absolute inset-5 rounded-xl border border-white/50"><span className="absolute -left-px -top-px h-7 w-7 border-l-2 border-t-2 border-[#F26B1D]"/><span className="absolute -right-px -top-px h-7 w-7 border-r-2 border-t-2 border-[#F26B1D]"/><span className="absolute -bottom-px -left-px h-7 w-7 border-b-2 border-l-2 border-[#F26B1D]"/><span className="absolute -bottom-px -right-px h-7 w-7 border-b-2 border-r-2 border-[#F26B1D]"/></div>}
                </div>
                <div className="mt-4 flex flex-wrap justify-center gap-3"><button onClick={() => void startCamera()} disabled={cameraActive} className="rounded-lg border border-[#D9DFE7] px-4 py-2.5 text-xs font-bold disabled:opacity-50">Start webcam</button><button onClick={() => void captureCameraFrame()} disabled={!cameraActive || scanBusy} className="btn px-5 py-2.5 text-xs">Capture & analyze</button><button onClick={stopCamera} disabled={!cameraActive} className="rounded-lg border border-rose-200 px-4 py-2.5 text-xs font-bold text-rose-600 disabled:opacity-50">Stop camera</button></div>
                <p className="mt-3 text-center text-[11px] text-[#5B6779]">Camera permission is requested by your browser. Live capture requires HTTPS or localhost.</p>
              </div>}
              {scanMode === 'speech' && <div className="mx-auto max-w-2xl rounded-2xl border border-[#D9DFE7] bg-[#F8FAFC] p-5 sm:p-7">
                <div className="text-center"><span className={`mx-auto grid h-16 w-16 place-items-center rounded-full ${speechActive ? 'bg-rose-100 text-rose-600' : 'bg-orange-100 text-[#F26B1D]'}`}><Activity size={28}/></span><h3 className="dh mt-4 text-xl font-bold">Voice donation assistant</h3><p className="mt-2 text-xs leading-5 text-[#5B6779]">Speak naturally, for example: “I want to donate five good condition shirts, pickup at 12 Main Street tomorrow.” Mention item, quantity, condition, pickup address and date when possible.</p></div>
                <div className="mt-5 flex justify-center gap-3"><button onClick={startSpeechRecognition} disabled={speechActive} className="btn px-5 py-2.5 text-xs disabled:opacity-50">Start speaking</button><button onClick={stopSpeechRecognition} disabled={!speechActive} className="rounded-lg border border-[#D9DFE7] px-5 py-2.5 text-xs font-bold disabled:opacity-50">Stop listening</button></div>
                <textarea value={speechTranscript} onChange={e => setSpeechTranscript(e.target.value)} rows={4} placeholder="Your speech transcript will appear here. You can also edit it…" className="field mt-5 resize-y"/>
                <button onClick={() => void processSpeechDonation()} disabled={speechBusy || !speechTranscript.trim()} className="btn mt-3 flex w-full items-center justify-center gap-2 px-4 py-3 text-sm disabled:opacity-50">{speechBusy ? 'Understanding donation…' : 'Understand & fill donation details'}</button>
                <p className="mt-3 text-[11px] text-[#5B6779]">Speech recognition runs in your browser; the transcript is sent to the secured backend for extracting donation fields.</p>
              </div>}
              {scanBusy && <div className="mt-5 flex items-center justify-center gap-3 rounded-xl bg-orange-50 p-4 text-sm font-semibold text-[#A9470B]"><span className="h-5 w-5 animate-spin rounded-full border-2 border-orange-200 border-t-[#F26B1D]"/>AI is analyzing your item…</div>}
              {scanResult && <div className="mt-6 rounded-2xl border border-[#D9DFE7] bg-white p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[11px] font-bold uppercase tracking-wider text-[#0F9D8A]">AI extraction result</p><h3 className="dh mt-1 text-2xl font-bold">{scanResult.itemName === 'Others' ? (scanResult.customName || 'Other item') : scanResult.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">{ITEM_TO_CATEGORY[scanResult.itemName] || 'Other'} · {scanResult.condition || 'Good'} · {fmtQty(scanResult.quantity || 1, scanResult.unit || unitFor(scanResult.itemName))}</p></div><span className="rounded-full bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-700">{Math.round((Number(scanResult.confidence) || 0) * 100)}% confidence</span></div>
                {scanResult.description && <p className="mt-3 text-sm leading-6 text-[#5B6779]">{scanResult.description}</p>}
                <button onClick={useScanResult} className="btn mt-5 flex w-full items-center justify-center gap-2 px-4 py-3 text-sm"><PackagePlus size={16}/> Use details in donation form</button>
              </div>}
              <div className="mt-6 border-t border-[#EDF0F4] pt-4 text-center text-[11px] leading-5 text-[#5B6779]">AI output is an estimate. Confirm item, quantity, condition and pickup details before submitting. Items should be clean, safe and not expired.</div>
            </div>
          </section>}

          {section === 'My Donations' && <section className="panel p-5 sm:p-7">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><h2 className="dh text-xl font-bold">My donations</h2><p className="text-xs text-[#5B6779]">{donations.length} total · refreshes every 30 seconds</p></div>
              <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search donations" className="field !pl-9 sm:w-64" /></div></div>
            {visibleDonations.length === 0 ? <div className="py-14 text-center"><History size={30} className="mx-auto text-slate-400" /><p className="mt-3 text-sm font-semibold">No donations to display</p><button onClick={() => setSection('Donate Items')} className="btn mt-4 px-4 py-2.5 text-xs">Donate items</button></div>
              : <div className="mt-5 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead><tr className="border-b border-[#D9DFE7] text-[11px] text-[#5B6779]"><th className="pb-3 font-semibold">Item</th><th className="pb-3 font-semibold">Category</th><th className="pb-3 font-semibold">Quantity</th><th className="pb-3 font-semibold">Status</th><th className="pb-3 font-semibold">Actions</th></tr></thead>
                <tbody>{visibleDonations.map((d, i) => <tr key={d.id || i} className="border-b border-[#EDF0F4]"><td className="py-3.5 font-semibold">{d.itemName}</td><td className="py-3.5"><span className="mr-2 inline-block h-2 w-2 rounded-sm" style={{ background: CAT_COLORS[d.type] || '#94A3B8' }} />{d.type}</td><td className="py-3.5 tabular-nums">{fmtQty(d.quantity, getUnit(d))}</td><td className="py-3.5"><span className="rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: `${STATUS_COLORS[d.status] || '#94A3B8'}1F`, color: STATUS_COLORS[d.status] || '#5B6779' }}>{d.status}</span></td><td className="py-3.5">{canModify(d) ? <div className="flex gap-2"><button disabled={busy} onClick={() => openEdit(d)} className="rounded-md border border-[#D9DFE7] px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">Edit</button><button disabled={busy} onClick={() => void deleteDonation(d)} className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"><Trash2 size={13} />Delete</button></div> : <span className="text-[11px] text-[#5B6779]" title="Edit/delete sirf Pending donation par hota hai, jiska pickup schedule na bana ho">Locked</span>}</td></tr>)}</tbody></table></div>}
            {editTarget && <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitEdit} className="my-auto w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-[#F26B1D]">Edit donation</p><h3 className="dh mt-1 text-xl font-bold">{editTarget.itemName}</h3></div><button type="button" onClick={() => setEditTarget(null)} className="rounded-lg p-2 hover:bg-slate-100" aria-label="Close"><X size={18} /></button></div>
              <div className="mt-5 space-y-4">
                <label className="block text-xs font-semibold">Item
                  <select value={editForm.itemName} onChange={e => setEditForm(f => ({ ...f, itemName: e.target.value, unit: unitFor(e.target.value) }))} className="field mt-1.5">
                    {Object.entries(ITEM_GROUPS).map(([g, items]) => <optgroup key={g} label={g}>{items.map(i => <option key={i} value={i}>{i}</option>)}</optgroup>)}
                    <option value="Others">Others</option>
                  </select></label>
                {editForm.itemName === 'Others' && <label className="block text-xs font-semibold">Item name<input value={editForm.customItem} onChange={e => setEditForm(f => ({ ...f, customItem: e.target.value }))} maxLength={80} className="field mt-1.5" /></label>}
                <div className="grid gap-4 sm:grid-cols-3">
                  <label className="block text-xs font-semibold">Quantity<input type="number" min="1" max="10000" value={editForm.quantity} onChange={e => setEditForm(f => ({ ...f, quantity: e.target.value }))} className="field mt-1.5" required /></label>
                  <label className="block text-xs font-semibold">Unit<select value={editForm.unit} onChange={e => setEditForm(f => ({ ...f, unit: e.target.value }))} className="field mt-1.5">{UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select></label>
                  <label className="block text-xs font-semibold">Condition<select value={editForm.condition} onChange={e => setEditForm(f => ({ ...f, condition: e.target.value }))} className="field mt-1.5"><option>New</option><option>Like new</option><option>Good</option><option>Fair</option></select></label>
                </div>
                <label className="block text-xs font-semibold">Pickup address<input value={editForm.pickupAddress} onChange={e => setEditForm(f => ({ ...f, pickupAddress: e.target.value }))} minLength={5} maxLength={300} className="field mt-1.5" required /></label>
                <label className="block text-xs font-semibold">Preferred pickup date<input type="date" min={new Date().toISOString().slice(0, 10)} value={editForm.pickupDate} onChange={e => setEditForm(f => ({ ...f, pickupDate: e.target.value }))} className="field mt-1.5" required /></label>
              </div>
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setEditTarget(null)} className="rounded-lg border border-[#D9DFE7] px-4 py-3 text-sm font-semibold">Cancel</button><button disabled={busy} className="btn px-5 py-3 text-sm">{busy ? 'Saving…' : 'Save changes'}</button></div>
              <p className="mt-3 text-[11px] text-[#5B6779]">Sirf Pending donation edit ho sakti hai. Pickup schedule banne ke baad ye lock ho jati hai.</p></form></div>}
          </section>}

          {section === 'NGO Requests' && <section className="panel p-5 sm:p-7">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div><h2 className="dh text-xl font-bold">Find NGO requests</h2><p className="text-xs text-[#5B6779]">Support verified NGOs by fulfilling their active needs.</p></div>
              <div className="grid gap-2 sm:grid-cols-[minmax(200px,1fr)_160px]"><div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={requestSearch} onChange={e => setRequestSearch(e.target.value)} placeholder="Search NGO, item or location" className="field !pl-9" /></div>
                <select value={requestCategory} onChange={e => setRequestCategory(e.target.value)} className="field"><option>All</option>{Object.keys(ITEM_GROUPS).map(c => <option key={c}>{c}</option>)}</select></div>
            </div>
            {ngoLoading ? <div className="py-16 text-center"><div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-[#F26B1D]/20 border-t-[#F26B1D]" /><p className="mt-3 text-xs text-[#5B6779]">Loading NGO requirements…</p></div>
              : filteredNgoRequests.length === 0 ? <div className="mt-6 rounded-xl border border-dashed border-[#D9DFE7] p-10 text-center"><HeartHandshake size={30} className="mx-auto text-slate-400" /><p className="mt-3 text-sm font-semibold">No active NGO requests found</p><button onClick={() => void loadNgoRequests()} className="btn mt-4 px-4 py-2.5 text-xs">Refresh requests</button></div>
                : <div className="mt-6 grid gap-4 xl:grid-cols-2">{filteredNgoRequests.map((r: any) => <article key={r.id} className="rounded-xl border border-[#D9DFE7] bg-white p-5 transition hover:shadow-md" style={{ borderLeft: `4px solid ${CAT_COLORS[r.category] || '#94A3B8'}` }}>
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs font-semibold text-[#0F9D8A]">{r.ngoName || 'Verified NGO'}</p><h3 className="dh mt-1 text-xl font-bold">{r.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">{r.category} · {r.location}</p><div className="mt-2 flex items-center gap-2 text-xs"><Phone size={13} className="shrink-0 text-[#F26B1D]" /><span className="text-[#5B6779]">Phone:</span>{r.ngoPhone ? <a href={`tel:${String(r.ngoPhone).replace(/\s/g, '')}`} className="font-semibold text-[#2F5BEA] hover:underline">{r.ngoPhone}</a> : <span className="font-semibold text-[#5B6779]">Not provided</span>}</div></div><span className="shrink-0 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">Verified</span></div>
                  <p className="mt-3 line-clamp-3 text-sm leading-6 text-[#5B6779]">{r.notes || 'This organization has requested support for this item.'}</p>
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-[#F6F8FB] p-3 text-xs">
                    <div><p className="text-[#5B6779]">Remaining need</p><p className="dh mt-1 text-xl font-bold">{r.remainingQuantity} <span className="text-xs font-medium text-[#5B6779]">{getUnit(r)}</span></p></div>
                    <div><p className="text-[#5B6779]">Urgency</p><p className={`mt-1 text-sm font-bold ${r.urgency === 'Critical' ? 'text-rose-600' : r.urgency === 'High' ? 'text-orange-600' : 'text-amber-700'}`}>{r.urgency || 'Medium'}</p></div>
                    <div><p className="text-[#5B6779]">Needed by</p><p className="mt-1 font-semibold">{r.neededBy ? new Date(`${r.neededBy}T00:00:00`).toLocaleDateString('en-IN') : 'Flexible'}</p></div>
                    <div><p className="text-[#5B6779]">Posted</p><p className="mt-1 font-semibold">{r.createdAt ? new Date(r.createdAt).toLocaleDateString('en-IN') : 'Recently'}</p></div></div>
                  <button onClick={() => { setSelectedRequest(r); setRequestDonateQuantity('1'); setRequestPickupAddress(''); setRequestPickupDate(''); }} className="btn mt-4 flex w-full items-center justify-center gap-2 px-4 py-3 text-sm">Donate to this need <ArrowUpRight size={16} /></button></article>)}</div>}
            {selectedRequest && <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitNgoNeedDonation} className="w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-[#F26B1D]">Donation pledge</p><h3 className="dh mt-1 text-xl font-bold">{selectedRequest.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">For {selectedRequest.ngoName || 'verified NGO'} · {fmtQty(selectedRequest.remainingQuantity, getUnit(selectedRequest))} remaining</p></div><button type="button" onClick={() => setSelectedRequest(null)} className="rounded-lg p-2 hover:bg-slate-100"><X size={18} /></button></div>
              <div className="mt-5 space-y-4">
                <label className="block text-xs font-semibold">Quantity to donate ({getUnit(selectedRequest)})<input type="number" min="1" max={selectedRequest.remainingQuantity} value={requestDonateQuantity} onChange={e => setRequestDonateQuantity(e.target.value)} className="field mt-1.5" required /></label>
                <label className="block text-xs font-semibold">Your pickup address<input value={requestPickupAddress} onChange={e => setRequestPickupAddress(e.target.value)} minLength={5} maxLength={300} placeholder="Street, city, pincode" className="field mt-1.5" required /></label>
                <label className="block text-xs font-semibold">Preferred pickup date<input type="date" min={new Date().toISOString().slice(0, 10)} value={requestPickupDate} onChange={e => setRequestPickupDate(e.target.value)} className="field mt-1.5" required /></label></div>
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setSelectedRequest(null)} className="rounded-lg border border-[#D9DFE7] px-4 py-3 text-sm font-semibold">Cancel</button><button disabled={busy} className="btn px-5 py-3 text-sm">{busy ? 'Submitting…' : 'Confirm donation'}</button></div>
              <p className="mt-3 text-[11px] text-[#5B6779]">Your pledge is saved as a donor donation and awaits review.</p></form></div>}
          </section>}

          {section === 'Matches' && <section className="space-y-5">
            <div className="panel p-5 sm:p-7">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div><h2 className="dh text-xl font-bold">Matches</h2><p className="text-xs text-[#5B6779]">Your donations that match an active NGO request for the same item. Updates every 30 seconds.</p></div>
                <div className="grid gap-2 sm:grid-cols-[minmax(200px,1fr)_170px]">
                  <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={matchSearch} onChange={e => setMatchSearch(e.target.value)} placeholder="Search item, NGO or location" className="field !pl-9" /></div>
                  <select value={matchFilter} onChange={e => setMatchFilter(e.target.value as any)} className="field"><option>All</option><option>To schedule</option><option>Scheduled</option></select>
                </div>
              </div>
              <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                {[['Total matches', matchCount, '#F26B1D'], ['To schedule', unscheduledCount, '#F59E0B'], ['Scheduled', matchCount - unscheduledCount, '#0F9D8A']].map(([l, v, c]) => <div key={l as string} className="rounded-lg bg-[#F6F8FB] p-3" style={{ borderTop: `3px solid ${c}` }}><p className="text-[11px] text-[#5B6779]">{l}</p><p className="dh text-2xl font-bold tabular-nums">{v}</p></div>)}
              </div>
            </div>

            {visibleMatches.length === 0 ? <div className="panel p-12 text-center"><GitMerge size={30} className="mx-auto text-slate-400" /><p className="mt-3 text-sm font-semibold">{matchCount === 0 ? 'No matches yet' : 'No matches for this filter'}</p><p className="mx-auto mt-1 max-w-sm text-xs text-[#5B6779]">{matchCount === 0 ? 'When one of your donations matches an NGO request for the same item, it will appear here automatically.' : 'Try another search or filter.'}</p>
              <div className="mt-4 flex justify-center gap-2"><button onClick={() => setSection('Donate Items')} className="btn px-4 py-2.5 text-xs">Donate items</button><button onClick={() => setSection('NGO Requests')} className="rounded-lg border border-[#D9DFE7] px-4 py-2.5 text-xs font-semibold hover:bg-slate-50">Browse NGO needs</button></div></div>
              : <div className="grid gap-4 xl:grid-cols-2">{visibleMatches.map(m => { const r = m.request, d = m.donation, s = m.schedule; const color = CAT_COLORS[r.category] || CAT_COLORS[d.type] || '#94A3B8'; const phone = getNgoPhone(r); return <article key={m.key} className="panel overflow-hidden" style={{ borderLeft: `4px solid ${color}` }}>
                <div className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F9D8A]"><GitMerge size={13} /> Matched item</p><h3 className="dh mt-1 text-xl font-bold">{d.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">{r.category || d.type} · your donation: {fmtQty(d.quantity, getUnit(d))} · NGO needs: {fmtQty(r.remainingQuantity, getUnit(r))}</p></div>
                    <span className="shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold" style={s?.status === 'Confirmed' ? { background: '#0F9D8A1F', color: '#0F9D8A' } : s?.status === 'Rejected' ? { background: '#E11D481F', color: '#BE123C' } : { background: '#F59E0B1F', color: '#B45309' }}>{!s ? 'Needs schedule' : s.status === 'Confirmed' ? 'Confirmed by NGO' : s.status === 'Rejected' ? 'Rejected by NGO' : 'Waiting for NGO'}</span>
                  </div>

                  <div className="mt-4 rounded-lg border border-[#E4E9F0] bg-[#F6F8FB] p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#5B6779]"><Building2 size={14} /> NGO details</div>
                    <p className="dh mt-1.5 text-lg font-bold">{r.ngoName || 'Verified NGO'}</p>
                    {(r.ngoDescription || r.ngoAbout) && <p className="mt-1 line-clamp-3 text-xs leading-5 text-[#5B6779]">{r.ngoDescription || r.ngoAbout}</p>}
                    <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                      <div className="flex items-start gap-2"><MapPin size={14} className="mt-0.5 shrink-0 text-[#F26B1D]" /><div><p className="text-[#5B6779]">Area</p><p className="font-semibold">{r.location || '—'}</p></div></div>
                      <div className="flex items-start gap-2"><Phone size={14} className="mt-0.5 shrink-0 text-[#F26B1D]" /><div><p className="text-[#5B6779]">Phone</p>{phone ? <a href={`tel:${String(phone).replace(/\s/g, '')}`} className="font-semibold text-[#2F5BEA] hover:underline">{phone}</a> : <p className="font-semibold">Not provided</p>}</div></div>
                    </div>
                    <p className="mt-3 text-[11px] text-[#5B6779]">Only the organization name, area and phone are shared. Other personal details stay private.</p>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg bg-[#F6F8FB] p-3"><p className="text-[#5B6779]">Matched quantity</p><p className="dh mt-1 text-xl font-bold tabular-nums">{fmtQty(m.matchedQty, getUnit(d))}</p></div>
                    <div className="rounded-lg bg-[#F6F8FB] p-3"><p className="text-[#5B6779]">Urgency · needed by</p><p className={`mt-1 text-sm font-bold ${r.urgency === 'Critical' ? 'text-rose-600' : r.urgency === 'High' ? 'text-orange-600' : 'text-amber-700'}`}>{r.urgency || 'Medium'} <span className="font-medium text-[#5B6779]">· {r.neededBy ? new Date(`${r.neededBy}T00:00:00`).toLocaleDateString('en-IN') : 'Flexible'}</span></p></div>
                  </div>

                  {s ? <div className={`mt-3 rounded-lg border p-4 text-xs ${s.status === 'Rejected' ? 'border-rose-200 bg-rose-50 text-rose-800' : s.status === 'Confirmed' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                    <p className="flex items-center gap-2 font-semibold"><CalendarClock size={14} /> {s.status === 'Confirmed' ? 'Pickup confirmed by the NGO' : s.status === 'Rejected' ? 'The NGO rejected this pickup. Please schedule a new time.' : 'Pickup request sent · waiting for the NGO to confirm'}</p>
                    <div className="mt-2 grid gap-2 sm:grid-cols-3">
                      <div><p className="opacity-70">Location</p><p className="font-semibold">{s.pickupAddress}</p></div>
                      <div><p className="opacity-70">Date</p><p className="font-semibold">{fmtDate(s.pickupDate)}</p></div>
                      <div><p className="opacity-70">Time</p><p className="inline-flex items-center gap-1 font-semibold"><Clock size={12} />{fmtTime(s.pickupTime)}</p></div>
                    </div>
                    {s.note && <p className="mt-2 opacity-80">Your note: {s.note}</p>}
                    {s.ngoResponseNote && <p className="mt-2 font-semibold">Message from NGO: <span className="font-normal">{s.ngoResponseNote}</span></p>}
                  </div> : null}

                  <button onClick={() => openSchedule(m)} className={`mt-4 flex w-full items-center justify-center gap-2 px-4 py-3 text-sm ${s && s.status !== 'Rejected' ? 'rounded-lg border border-[#D9DFE7] font-semibold hover:bg-slate-50' : 'btn'}`}><CalendarClock size={16} /> {!s ? 'Schedule pickup & send to NGO' : s.status === 'Rejected' ? 'Schedule a new pickup' : 'Reschedule pickup'}</button>
                </div></article>; })}</div>}

            {scheduleTarget && <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitSchedule} className="w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-[#F26B1D]">Schedule delivery</p><h3 className="dh mt-1 text-xl font-bold">{scheduleTarget.donation.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">Pickup for {scheduleTarget.request.ngoName || 'verified NGO'} · {fmtQty(scheduleTarget.matchedQty, getUnit(scheduleTarget.donation))}</p></div><button type="button" onClick={() => setScheduleTarget(null)} className="rounded-lg p-2 hover:bg-slate-100"><X size={18} /></button></div>
              <div className="mt-5 space-y-4">
                <label className="block text-xs font-semibold">Pickup location<input value={schedAddress} onChange={e => setSchedAddress(e.target.value)} minLength={5} maxLength={300} placeholder="Street, city, pincode" className="field mt-1.5" required /></label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-xs font-semibold">Pickup date<input type="date" min={new Date().toISOString().slice(0, 10)} value={schedDate} onChange={e => setSchedDate(e.target.value)} className="field mt-1.5" required /></label>
                  <label className="block text-xs font-semibold">Pickup time<input type="time" value={schedTime} onChange={e => setSchedTime(e.target.value)} className="field mt-1.5" required /></label>
                </div>
                <label className="block text-xs font-semibold">Note for the NGO (optional)<input value={schedNote} onChange={e => setSchedNote(e.target.value)} maxLength={200} placeholder="Landmark, gate number, who to ask for…" className="field mt-1.5" /></label>
              </div>
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setScheduleTarget(null)} className="rounded-lg border border-[#D9DFE7] px-4 py-3 text-sm font-semibold">Cancel</button><button disabled={busy} className="btn px-5 py-3 text-sm">{busy ? 'Sending…' : 'Send to NGO'}</button></div>
              <p className="mt-3 text-[11px] text-[#5B6779]">The NGO receives this schedule as a pickup request and can confirm it.</p></form></div>}
          </section>}

          {section === 'Profile & Settings' && <div className="grid gap-5 xl:grid-cols-[1fr_.6fr]"><section className="panel p-6 sm:p-8">
            <h2 className="dh text-xl font-bold">Profile & settings</h2><p className="mt-1 text-xs text-[#5B6779]">Your authenticated account information</p>
            <div className="mt-6 flex items-center gap-4 border-b border-[#E4E9F0] pb-6"><span className="grid h-14 w-14 place-items-center rounded-xl bg-[#0E1726] text-xl font-bold text-white">{(user?.displayName || 'D').slice(0, 1).toUpperCase()}</span><div><p className="font-semibold">{user?.displayName}</p><p className="text-xs text-[#5B6779]">Donor account</p></div><span className="ml-auto rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">Session verified</span></div>
            <div className="mt-5 space-y-4"><div><label className="mb-1.5 block text-xs font-semibold">Display name</label><input value={profileName} onChange={e => setProfileName(e.target.value)} className="field" /></div>
              <div><label className="mb-1.5 block text-xs font-semibold">Email address</label><input value={user?.email || ''} readOnly className="field cursor-not-allowed !bg-[#F6F8FB] text-slate-500" /></div>
              <p className="text-[11px] text-[#5B6779]">Profile editing is a preview; a profile-update API is not configured.</p></div></section>
            <section className="panel h-fit p-6"><h3 className="dh text-lg font-bold">Account security</h3><p className="mt-2 text-xs leading-5 text-[#5B6779]">Your session is verified by the AI-Bridge authentication API. Sign out on shared devices.</p><button onClick={logout} className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-100"><LogOut size={16} /> Sign out securely</button></section></div>}

          <footer className="mt-10 flex flex-col justify-between gap-2 border-t border-[#D9DFE7] pt-5 text-[11px] text-[#5B6779] sm:flex-row"><span>© 2026 AI-Bridge Network · Smart Donation & Auto-Cataloguing Hub</span><span className="inline-flex items-center gap-1"><ShieldCheck size={12} /> Protected donor workspace</span></footer>
        </div>
      </main>
    </div>
  </div>;
}