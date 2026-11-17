import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, ClipboardList, HandHeart, Settings as SettingsIcon, LogOut, Bell, Menu, X, Plus, Search,
  MapPin, Clock3, CheckCircle2, AlertCircle, RefreshCw, Trash2, ChevronRight, ShieldCheck, Boxes, Activity,
  ArrowUpRight, HeartHandshake, PackageSearch, CircleUserRound, Mail, CalendarClock, Camera, Check, XCircle
} from 'lucide-react';

type User = { id: string; email: string; role: 'ngo'; displayName: string };
type NearbyPickup = { id: string; itemName: string; pickupAddress: string; pickupLatitude?: number | null; pickupLongitude?: number | null; ngoPickupLocationAddress?: string | null; ngoPickupLocationLatitude?: number | null; ngoPickupLocationLongitude?: number | null; distance?: number | null };
type RequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Fulfilled' | 'Cancelled';
type NgoRequest = {
  id: string; itemName: string; category: string; quantity: number; unit?: string; receivedQuantity?: number; remainingQuantity?: number;
  urgency: 'Low' | 'Medium' | 'High' | 'Critical'; neededBy: string | null; location: string;
  latitude?: number | null; longitude?: number | null;
  notes: string | null; phone?: string; status: RequestStatus; createdAt: string;
};
type ScheduleStatus = 'Pending' | 'Confirmed' | 'Rejected';
type ProofKind = 'Pickup' | 'Delivered';
type MatchedDonation = {
  id: string; itemName: string; category: string; quantity: number; unit?: string; quantityUnit?: string; condition: string;
  pickupAddress: string; pickupDate: string; status: string; createdAt: string;
  matchType?: 'pledged' | 'category'; requestItem?: string | null;
  // the NGO request this donation belongs to (pledged request, or the request the donor scheduled a pickup for)
  requestId?: string | null;
  // pickup schedule sent by the donor (present only after the donor schedules a delivery)
  scheduleId?: string | null; scheduleRequestId?: string | null;
  schedulePickupAddress?: string | null; schedulePickupDate?: string | null; schedulePickupTime?: string | null;
  scheduleNote?: string | null; scheduleStatus?: ScheduleStatus | null;
  scheduleResponseNote?: string | null; scheduleRespondedAt?: string | null;
  scheduleReceivedAt?: string | null; scheduleProofs?: { id: string; kind: ProofKind; createdAt: string }[] | null;
  pickupLatitude?: number | null; pickupLongitude?: number | null;
  // NGO-selected pickup location, returned by the backend after confirmation.
  ngoPickupLocationAddress?: string | null;
  ngoPickupLocationLatitude?: number | null;
  ngoPickupLocationLongitude?: number | null;
};
type Section = 'Dashboard' | 'Create Request' | 'My Requests' | 'Matched Donations' | 'Settings';
type Notice = { kind: 'success' | 'error' | 'info'; text: string };
type Responding = { match: MatchedDonation; action: 'confirm' | 'reject' };

const API_BASE = (((import.meta as any).env?.VITE_API_BASE_URL as string | undefined) || 'http://localhost:4000').replace(/\/$/, '');

type GeoPoint = { latitude: number; longitude: number; label: string; detail?: string };
declare global { interface Window { L?: any; __aibridgeLeafletPromise?: Promise<any>; } }
async function loadLeaflet(): Promise<any> {
  if (window.L) return window.L;
  if (!window.__aibridgeLeafletPromise) {
    window.__aibridgeLeafletPromise = new Promise((resolve, reject) => {
      if (!document.querySelector('link[data-aibridge-leaflet]')) {
        const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; link.dataset.aibridgeLeaflet = '1'; document.head.appendChild(link);
      }
      const existing = document.querySelector('script[data-aibridge-leaflet]') as HTMLScriptElement | null;
      if (existing) { existing.addEventListener('load', () => resolve(window.L)); existing.addEventListener('error', reject); if (window.L) resolve(window.L); return; }
      const script = document.createElement('script'); script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'; script.async = true; script.dataset.aibridgeLeaflet = '1';
      script.onload = () => window.L ? resolve(window.L) : reject(new Error('Map library could not be initialized.'));
      script.onerror = () => reject(new Error('Map library could not be loaded.')); document.head.appendChild(script);
    });
  }
  return window.__aibridgeLeafletPromise;
}
function GeoMap({ center, markers, height = 300, centerLabel = 'Map center' }: { center: { latitude: number; longitude: number }; markers: GeoPoint[]; height?: number; centerLabel?: string }) {
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let map: any = null; let disposed = false;
    loadLeaflet().then((L) => {
      if (disposed || !host.current) return;
      map = L.map(host.current, { scrollWheelZoom: false }).setView([center.latitude, center.longitude], 11);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
      const all = [{ latitude: center.latitude, longitude: center.longitude, label: centerLabel, detail: 'Reference location' }, ...markers];
      const bounds: any[] = [];
      all.forEach((p, i) => {
        if (!Number.isFinite(Number(p.latitude)) || !Number.isFinite(Number(p.longitude))) return;
        const point = [Number(p.latitude), Number(p.longitude)]; bounds.push(point);
        const marker = L.marker(point).addTo(map);
        marker.bindPopup(`<strong>${String(p.label).replace(/[<>&]/g, '')}</strong>${p.detail ? `<br/>${String(p.detail).replace(/[<>&]/g, '')}` : ''}`);
      });
      if (bounds.length > 1) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13 });
    }).catch(() => { if (host.current) host.current.innerHTML = '<div style="padding:24px;text-align:center;color:#64748b;font-size:12px">Map could not be loaded. Check your internet connection.</div>'; });
    return () => { disposed = true; if (map) map.remove(); };
  }, [center.latitude, center.longitude, JSON.stringify(markers)]);
  return <div ref={host} style={{ height, width: '100%', zIndex: 0 }} className="rounded-xl bg-slate-100" aria-label="Location map" />;
}

function NgoPickupLocationPicker({ address, onAddressChange, point, onPointChange }: {
  address: string; onAddressChange: (value: string) => void;
  point: { latitude: number; longitude: number } | null;
  onPointChange: (value: { latitude: number; longitude: number } | null) => void;
}) {
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [searchNonce, setSearchNonce] = useState(0);
  const [searchMessage, setSearchMessage] = useState('');
  useEffect(() => {
    const q = address.trim();
    if (q.length < 3 || point) { setSuggestions([]); setOpen(false); return; }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const response = await fetch(`${API_BASE}/api/geocode/search?q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('Address search failed');
        const data = await response.json();
        if (!cancelled) {
          setSuggestions((data.features || []).filter((f: any) => {
            const c = f?.geometry?.coordinates;
            return Array.isArray(c) && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1]));
          }));
          setOpen(true);
          setSearchMessage((data.features || []).length ? '' : 'No exact match found. Add area, city or PIN code and search again.');
        }
      } catch { if (!cancelled) setError('Address search is unavailable. Try another address or use live GPS.'); }
      finally { if (!cancelled) setSearching(false); }
    }, 350);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [address, point, searchNonce]);
  const labelFor = (f: any) => {
    const p = f?.properties || {};
    return String(p.label || [p.name, p.street, p.suburb, p.city || p.town || p.village, p.state, p.postcode, p.country]
      .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', '));
  };
  function choose(f: any) {
    const [longitude, latitude] = f.geometry.coordinates;
    onAddressChange(labelFor(f) || `${latitude}, ${longitude}`);
    onPointChange({ latitude: Number(latitude), longitude: Number(longitude) });
    setSuggestions([]); setOpen(false); setError(''); setSearchMessage('');
  }
  async function useLive() {
    if (!navigator.geolocation) { setError('This browser does not support GPS location.'); return; }
    setLocating(true); setError('');
    navigator.geolocation.getCurrentPosition(async position => {
      const latitude = position.coords.latitude, longitude = position.coords.longitude;
      try {
        const response = await fetch(`${API_BASE}/api/geocode/reverse?lat=${latitude}&lon=${longitude}`);
        const data = response.ok ? await response.json().catch(() => ({})) : {};
        const label = labelFor(data?.features?.[0]) || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
        onAddressChange(label); onPointChange({ latitude, longitude });
      } catch {
        onAddressChange(`${latitude.toFixed(6)}, ${longitude.toFixed(6)}`);
        onPointChange({ latitude, longitude });
      } finally { setLocating(false); }
    }, e => {
      setLocating(false);
      setError(e.code === 1 ? 'Location permission denied. Allow GPS access and try again.' : 'Could not detect GPS location.');
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }
  return <div className="mt-3">
    <label className="block text-xs font-semibold text-slate-800">NGO destination address</label>
    <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
      <div className="relative min-w-0 flex-1">
      <input value={address} onChange={e => { onAddressChange(e.target.value); onPointChange(null); setError(''); setSearchMessage(''); }} onFocus={() => suggestions.length && setOpen(true)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (address.trim().length >= 3) { setOpen(true); setSearchNonce(v => v + 1); } } }}
        placeholder="Search NGO address, area, landmark or PIN code" className="field" autoComplete="off" />
      {open && suggestions.length > 0 && <div className="absolute left-0 right-0 top-full z-[90] mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-xl">
        {suggestions.map((f, i) => <button key={`${f.geometry.coordinates.join(',')}-${i}`} type="button" onMouseDown={e => e.preventDefault()} onClick={() => choose(f)}
          className="block w-full rounded-md px-3 py-2 text-left text-xs hover:bg-emerald-50"><b className="block">{labelFor(f).split(',')[0] || 'Location'}</b><span className="text-slate-500">{labelFor(f)}</span></button>)}
      </div>}
      {searching && <p className="mt-1 text-[10px] text-slate-500">Searching map locations…</p>}
      {searchMessage && !searching && <p className="mt-1 text-[10px] text-amber-700">{searchMessage}</p>}
      </div>
      <button type="button" disabled={searching || address.trim().length < 3} onClick={() => { setError(''); setSearchMessage(''); setOpen(true); setSearchNonce(v => v + 1); }} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-[#0F9D8A] bg-white px-4 py-2.5 text-xs font-bold text-[#0F766E] hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50">
        <Search size={14}/>{searching ? 'Searching…' : 'Search on Map'}
      </button>
    </div>
    <button type="button" onClick={() => void useLive()} disabled={locating} className="mt-2 inline-flex items-center gap-2 rounded-lg bg-[#0F9D8A] px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
      <MapPin size={14}/>{locating ? 'Detecting live location…' : 'Use Live Location'}
    </button>
    {point && <div className="mt-4 overflow-hidden rounded-xl border border-emerald-200 bg-white shadow-sm">
      <div className="flex items-start gap-3 bg-emerald-50/80 px-4 py-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-emerald-700 shadow-sm"><MapPin size={16}/></span>
        <div className="min-w-0 flex-1"><p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Selected NGO destination</p><p className="mt-1 break-words text-xs font-semibold leading-5 text-slate-800">{address}</p><p className="mt-1 text-[10px] tabular-nums text-slate-500">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</p></div>
        <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-1 text-[9px] font-bold text-emerald-800">Selected</span>
      </div>
      <div className="border-t border-emerald-100 p-2"><GeoMap center={point} markers={[]} height={190} centerLabel="NGO destination"/></div>
    </div>}
    {!point && <p className="mt-2 text-[10px] text-[#5B6779]">Choose a destination from the suggestions or use Live Location. The selected destination and map point will be shared with the donor.</p>}
    {error && <p className="mt-2 text-xs text-rose-600">{error}</p>}
  </div>;
}

async function geocodeAddress(address: string): Promise<{ latitude: number; longitude: number }> {
  const cleanAddress = address.trim().replace(/\s+/g, ' ');
  if (cleanAddress.length < 5) {
    throw new Error('Enter a complete pickup address with area/locality, city and PIN code.');
  }
  if (/^(india|karnataka|uttarakhand|bihar|delhi|maharashtra|uttar pradesh)$/i.test(cleanAddress)) {
    throw new Error('Address is too broad. Enter your street/area, city, state and PIN code.');
  }

  const query = /\bindia\b/i.test(cleanAddress) ? cleanAddress : `${cleanAddress}, India`;
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&lang=en&limit=10`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('Address map lookup failed. Check your internet connection and try again.');
  }
  if (!response.ok) throw new Error('Map lookup is temporarily unavailable. Please try again.');

  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('Map service returned an invalid response. Please try again.');
  }

  const features = Array.isArray(data?.features) ? data.features : [];
  const indiaFeatures = features.filter((f: any) =>
    String(f?.properties?.country || '').toLowerCase() === 'india'
  );
  const candidates = indiaFeatures.length ? indiaFeatures : features;

  const valid = candidates
    .map((feature: any) => {
      const coords = feature?.geometry?.coordinates;
      const longitude = Number(coords?.[0]);
      const latitude = Number(coords?.[1]);
      const p = feature?.properties || {};
      const detailCount = [
        p.name, p.street, p.housenumber, p.postcode, p.city, p.town,
        p.village, p.suburb, p.district
      ].filter(Boolean).length;
      return { longitude, latitude, detailCount };
    })
    .filter((p: any) =>
      Number.isFinite(p.latitude) && Number.isFinite(p.longitude) &&
      p.latitude >= -90 && p.latitude <= 90 &&
      p.longitude >= -180 && p.longitude <= 180
    )
    .sort((a: any, b: any) => b.detailCount - a.detailCount);

  if (!valid.length) {
    throw new Error('Address not found. Enter the complete pickup area, city, state and PIN code.');
  }

  // Photon may omit optional street/postcode fields for a valid locality result.
  // Do not reject a valid coordinate only because those optional fields are absent.
  return { latitude: valid[0].latitude, longitude: valid[0].longitude };
}

const MAX_PROOFS = 6;
const NAV: { label: Section; icon: React.ElementType; description: string }[] = [
  { label: 'Dashboard', icon: LayoutDashboard, description: 'Your organization at a glance' },
  { label: 'Create Request', icon: ClipboardList, description: 'Tell donors what your organization needs' },
  { label: 'My Requests', icon: Boxes, description: 'Track requests submitted by your organization' },
  { label: 'Matched Donations', icon: HandHeart, description: 'Donations pledged or matching your needs' },
  { label: 'Settings', icon: SettingsIcon, description: 'Your account' },
];
const CATEGORIES = ['Clothing', 'Food', 'Books', 'Electronics', 'Other'];
const URGENCIES = ['Low', 'Medium', 'High', 'Critical'] as const;
const CAT_COLORS: Record<string, string> = { Clothing: '#F26B1D', Food: '#0F9D8A', Books: '#2F5BEA', Electronics: '#7C3AED', Other: '#94A3B8' };
const URG_COLORS: Record<string, string> = { Low: '#0F9D8A', Medium: '#F59E0B', High: '#F26B1D', Critical: '#E11D48' };
const STATUS_STYLE: Record<string, string> = { Pending: 'bg-amber-100 text-amber-800', Approved: 'bg-emerald-100 text-emerald-800', Rejected: 'bg-rose-100 text-rose-700', Fulfilled: 'bg-sky-100 text-sky-800', Cancelled: 'bg-slate-100 text-slate-600', Scheduled: 'bg-violet-100 text-violet-800', Completed: 'bg-emerald-100 text-emerald-800', Confirmed: 'bg-emerald-100 text-emerald-800' };
// Suggestions for the item field (category is picked automatically when one is chosen)
const ITEM_SUGGEST: Record<string, string> = Object.fromEntries(Object.entries({
  Clothing: ['T-Shirts', 'Shirts', 'Trousers', 'Jeans', 'Sweaters', 'Jackets', 'Blankets', 'School Uniforms', 'Shoes', 'Sarees'],
  Food: ['Rice', 'Wheat Flour', 'Pulses (Dal)', 'Cooking Oil', 'Sugar', 'Salt', 'Packaged Food', 'Canned Food', 'Baby Food', 'Dry Fruits'],
  Books: ['School Textbooks', 'Story Books', 'Notebooks', 'Dictionaries', 'Competitive Exam Books', 'Children Books', 'Reference Books', 'Workbooks', 'Encyclopedias', 'Drawing Books'],
  Electronics: ['Laptops', 'Desktop Computers', 'Tablets', 'Smartphones', 'Keyboards', 'Computer Mouse', 'Monitors', 'Printers', 'Headphones', 'Chargers'],
  Other: ['School Bags', 'Stationery Kits', 'Pens and Pencils', 'Water Bottles', 'Utensils', 'Cookware', 'Furniture', 'Chairs', 'Tables', 'First Aid Kits'],
}).flatMap(([c, items]) => items.map(i => [i, c])));

// ---- Units ----
const UNITS = ['pcs', 'kg', 'g', 'litre', 'ml', 'packets', 'boxes', 'pairs', 'sets', 'dozen'];
const DEFAULT_UNIT: Record<string, string> = {
  Rice: 'kg', 'Wheat Flour': 'kg', 'Pulses (Dal)': 'kg', Sugar: 'kg', Salt: 'kg', 'Dry Fruits': 'kg',
  'Cooking Oil': 'litre', 'Water Bottles': 'pcs',
  'Packaged Food': 'packets', 'Canned Food': 'pcs', 'Baby Food': 'packets',
  Shoes: 'pairs', 'Stationery Kits': 'sets', 'First Aid Kits': 'boxes',
};
const unitFor = (item: string) => DEFAULT_UNIT[item] || 'pcs';
const getUnit = (o: any): string => o?.unit || o?.quantityUnit || o?.quantity_unit || 'pcs';
const fmtQty = (q: unknown, u?: string) => `${q ?? 0} ${u || 'pcs'}`;

// Fallback: remember the unit of requests created from this browser, in case an older API does not send it back.
const UNIT_STORE = 'aibridge:request-units';
const readUnits = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(UNIT_STORE) || '{}'); } catch { return {}; } };
const saveUnit = (id: string, u: string) => { try { const m = readUnits(); m[id] = u; localStorage.setItem(UNIT_STORE, JSON.stringify(m)); } catch { /* storage unavailable */ } };
const withUnit = (r: NgoRequest): NgoRequest => ({ ...r, unit: (r as any).unit || (r as any).quantityUnit || (r as any).quantity_unit || readUnits()[String(r.id)] || 'pcs' });

const norm = (s: unknown) => String(s || '').trim().toLowerCase();

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=IBM+Plex+Sans:wght@400;500;600&display=swap');
.nd{--ink:#0E1726;--canvas:#EDF0F4;--line:#D9DFE7;--muted:#5B6779;--accent:#0F9D8A;--accent2:#0B8070;--orange:#F26B1D;
font-family:'IBM Plex Sans',system-ui,sans-serif;background:var(--canvas);color:var(--ink)}
.nd .dh{font-family:'Barlow',sans-serif;letter-spacing:-.01em}
.nd .panel{background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 0 rgba(14,23,38,.04)}
.nd .field{width:100%;border:1px solid var(--line);background:#fff;border-radius:8px;padding:.65rem .85rem;font-size:.875rem;color:var(--ink);outline:none}
.nd .field:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(15,157,138,.16)}
.nd .btn{background:var(--accent);color:#fff;font-weight:600;border-radius:8px;transition:transform .15s,box-shadow .15s,background .15s}
.nd .btn:hover{background:var(--accent2);transform:translateY(-1px);box-shadow:0 8px 18px rgba(15,157,138,.28)}
.nd .btn:disabled{opacity:.55;transform:none;box-shadow:none;cursor:not-allowed}
.nd .ghost{border:1px solid var(--line);background:#fff;border-radius:8px;font-weight:600;font-size:.8125rem;transition:background .15s}
.nd .ghost:hover{background:#F6F8FB}
.nd .grid-bg{background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:28px 28px}
.nd .live{position:relative}.nd .live::after{content:'';position:absolute;inset:0;border-radius:9999px;background:#22C55E;animation:ping 1.8s cubic-bezier(0,0,.2,1) infinite}
@keyframes ping{75%,100%{transform:scale(2.6);opacity:0}}
@keyframes draw{from{stroke-dashoffset:var(--len)}to{stroke-dashoffset:0}}
@keyframes rise{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
@keyframes flash{0%,100%{box-shadow:0 0 0 0 rgba(15,157,138,0)}50%{box-shadow:0 0 0 4px rgba(15,157,138,.25)}}
.nd .line-anim{stroke-dasharray:var(--len);animation:draw 1.4s ease-out both}
.nd .bar-anim{transform-origin:bottom;animation:rise .8s ease-out both}
.nd .scan{position:absolute;inset:0 auto 0 0;width:35%;background:linear-gradient(90deg,transparent,rgba(15,157,138,.28),transparent);animation:sweep 2.8s linear infinite}
.nd .flash{animation:flash 1.6s ease-in-out 3}
.nd tbody tr:hover{background:#F6F8FB}
@media(prefers-reduced-motion:reduce){.nd *{animation:none!important;transition:none!important}}
`;

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init, credentials: 'include', signal: AbortSignal.timeout(30000),
    headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || `Request failed (${response.status}).`);
  return payload as T;
}
// Shrink a photo in the browser before upload so it stays well under the 3 MB server limit.
async function resizeToDataUrl(file: File, max = 1280): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
const dateLabel = (value?: string | null) => {
  if (!value) return 'Not specified';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};
const timeLabel = (value?: string | null) => {
  if (!value) return '—';
  const [h, m] = value.split(':').map(Number);
  if (Number.isNaN(h)) return value;
  const d = new Date(); d.setHours(h, m || 0, 0, 0);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
};
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(p => p[0] || '').join('').toUpperCase() || 'N';
// Fulfilled quantity of a request (the API calculates it from pledged + NGO-confirmed donations).
const received = (r: NgoRequest) => Math.min(Number(r.receivedQuantity ?? 0), Number(r.quantity) || 0);
const remaining = (r: NgoRequest) => Math.max(0, (Number(r.quantity) || 0) - received(r));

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
const Status = ({ value }: { value: string }) => <span className={`inline-flex whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold ${STATUS_STYLE[value] || STATUS_STYLE.Pending}`}>{value}</span>;
const Urgency = ({ value }: { value: string }) => <span className="inline-flex items-center gap-1.5 text-xs font-semibold"><span className="h-2 w-2 rounded-sm" style={{ background: URG_COLORS[value] || '#F59E0B' }} />{value}</span>;
// Fulfilled bar: "15/20 boxes · 75%" with "15 fulfilled · 5 remaining" underneath.
const Progress = ({ got, total, unit, color = '#0F9D8A' }: { got: number; total: number; unit?: string; color?: string }) => {
  const g = Math.min(got, total);
  const pct = total ? Math.min(100, Math.round((g / total) * 100)) : 0;
  const left = Math.max(0, total - g);
  return <div className="min-w-[150px]">
    <div className="mb-1 flex justify-between gap-2 text-[11px]"><span className="tabular-nums">{g}/{total} {unit || 'pcs'}</span><b>{pct}%</b></div>
    <div className="h-1.5 overflow-hidden rounded-full bg-[#EDF0F4]"><div className="h-full rounded-full transition-all duration-1000" style={{ width: `${pct}%`, background: color }} /></div>
    <p className="mt-1 text-[10px] tabular-nums text-[#5B6779]"><span className="font-semibold text-[#0F9D8A]">{g} {unit || 'pcs'} fulfilled</span> · <span className={left === 0 ? 'font-semibold text-sky-700' : 'font-semibold text-[#B45309]'}>{left === 0 ? 'Complete' : `${left} ${unit || 'pcs'} remaining`}</span></p>
  </div>;
};
function Empty({ icon: Icon, title, detail, action, onAction }: { icon: React.ElementType; title: string; detail: string; action?: string; onAction?: () => void }) {
  return <div className="rounded-lg border border-dashed border-[#D9DFE7] px-5 py-12 text-center"><Icon size={26} className="mx-auto text-slate-400" /><h3 className="mt-3 text-sm font-semibold">{title}</h3><p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-[#5B6779]">{detail}</p>{action && onAction && <button onClick={onAction} className="btn mt-4 inline-flex items-center gap-2 px-4 py-2.5 text-xs">{action}<ChevronRight size={14} /></button>}</div>;
}
const Field = ({ label, children, className = '' }: { label: string; children: React.ReactNode; className?: string }) => <label className={`block ${className}`}><span className="mb-1.5 block text-xs font-semibold">{label}</span>{children}</label>;

const EMPTY_FORM = { itemName: '', category: 'Clothing', quantity: '1', unit: 'pcs', urgency: 'Medium' as typeof URGENCIES[number], neededBy: '', location: '', phone: '', notes: '' };

export default function NGODashboard() {
  const [user, setUser] = useState<User | null>(null);
  const [section, setSection] = useState<Section>('Dashboard');
  const [mobileNav, setMobileNav] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [requests, setRequests] = useState<NgoRequest[]>([]);
  const [matches, setMatches] = useState<MatchedDonation[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(new Date());
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [newMatchIds, setNewMatchIds] = useState<string[]>([]);
  const knownMatches = useRef<Set<string> | null>(null);
  const knownPickups = useRef<Set<string> | null>(null);
  const [matchFilter, setMatchFilter] = useState<'All' | 'Needs response' | 'Confirmed' | 'Rejected'>('All');
  const [responding, setResponding] = useState<Responding | null>(null);
  const [responseNote, setResponseNote] = useState('');
  const [ngoPickupAddress, setNgoPickupAddress] = useState('');
  const [ngoPickupPoint, setNgoPickupPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  // delivery proof photos chosen in the "Confirm pickup" window (uploaded right after the pickup is confirmed)
  const [proofFiles, setProofFiles] = useState<File[]>([]);
  const [proofKind, setProofKind] = useState<ProofKind>('Delivered');
  const [proofBusy, setProofBusy] = useState<string | null>(null); // "<scheduleId>:<kind>" while uploading from a card
  const [form, setForm] = useState(EMPTY_FORM);
  const [requestLocationPoint, setRequestLocationPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [editingRequest, setEditingRequest] = useState<NgoRequest | null>(null);
  const [ngoAddress, setNgoAddress] = useState('');
  const [ngoLatitude, setNgoLatitude] = useState<number | null>(null);
  const [ngoLongitude, setNgoLongitude] = useState<number | null>(null);
  const [locationSaving, setLocationSaving] = useState(false);

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);

  const loadData = useCallback(async (mode: 'first' | 'manual' | 'silent' = 'manual') => {
    if (mode === 'manual') setRefreshing(true);
    try {
      const [me, requestData, matchData, locationData] = await Promise.all([
        api<{ user: User }>('/api/auth/me'),
        api<{ requests: NgoRequest[] }>('/api/ngo/requests'),
        api<{ matches: MatchedDonation[] }>('/api/ngo/matched-donations'),
        api<{ location: { address?: string; latitude?: number; longitude?: number } | null }>('/api/ngo/location'),
      ]);
      if (me.user?.role !== 'ngo') throw new Error('This dashboard is only available to approved NGO accounts.');
      const list = Array.isArray(matchData.matches) ? matchData.matches : [];
      // live alert when a new donation appears after the first load
      if (knownMatches.current) {
        const fresh = list.filter(m => !knownMatches.current!.has(m.id));
        if (fresh.length) { setNewMatchIds(ids => [...ids, ...fresh.map(f => f.id)]); setNotice({ kind: 'info', text: `${fresh.length} new donation${fresh.length > 1 ? 's' : ''} received for your requests.` }); }
      }
      // live alert when a donor sends a new (or re-sent) pickup schedule
      const pendingNow = list.filter(m => m.scheduleStatus === 'Pending' && m.scheduleId);
      if (knownPickups.current) {
        const freshPickups = pendingNow.filter(m => !knownPickups.current!.has(m.scheduleId!));
        if (freshPickups.length) {
          setNewMatchIds(ids => [...ids, ...freshPickups.map(f => f.id)]);
          setNotice({ kind: 'info', text: `${freshPickups.length} new pickup request${freshPickups.length > 1 ? 's' : ''} waiting for your confirmation.` });
        }
      }
      knownMatches.current = new Set(list.map(m => m.id));
      knownPickups.current = new Set(pendingNow.map(m => m.scheduleId!));
      setUser(me.user);
      setNgoAddress(locationData.location?.address || '');
      setNgoLatitude(locationData.location?.latitude == null ? null : Number(locationData.location.latitude));
      setNgoLongitude(locationData.location?.longitude == null ? null : Number(locationData.location.longitude));
      setRequests(Array.isArray(requestData.requests) ? requestData.requests.map(withUnit) : []);
      setMatches(list);
      setLastSync(new Date());
      if (mode === 'manual') setNotice(null);
    } catch (error) {
      if (mode !== 'silent') setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not load NGO dashboard data.' });
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => {
    void loadData('first');
    const t = setInterval(() => void loadData('silent'), 30000); // live refresh
    return () => clearInterval(t);
  }, [loadData]);

  const pendingCount = requests.filter(r => r.status === 'Pending').length;
  const approvedCount = requests.filter(r => r.status === 'Approved').length;
  const pickupsToReview = matches.filter(m => m.scheduleStatus === 'Pending').length;
  const active = requests.filter(r => r.status !== 'Cancelled' && r.status !== 'Rejected');
  const openCount = active.filter(r => remaining(r) > 0).length;
  // Different units (kg, pcs…) cannot be added together, so the overall % is the average of each request's progress.
  const overallPct = active.length ? Math.round((active.reduce((s, r) => s + Math.min(1, received(r) / (r.quantity || 1)), 0) / active.length) * 100) : 0;
  // Totals are grouped per unit: "12 of 30 kg", "5 of 10 pcs"…
  const unitTotals = useMemo(() => {
    const t: Record<string, { got: number; need: number }> = {};
    requests.filter(r => r.status !== 'Cancelled' && r.status !== 'Rejected').forEach(r => {
      const u = r.unit || 'pcs'; t[u] = t[u] || { got: 0, need: 0 };
      t[u].got += received(r); t[u].need += r.quantity;
    });
    return Object.entries(t);
  }, [requests]);

  const analytics = useMemo(() => {
    const months: { label: string; key: string; count: number }[] = [];
    const base = new Date();
    for (let i = 5; i >= 0; i--) { const d = new Date(base.getFullYear(), base.getMonth() - i, 1); months.push({ label: d.toLocaleString('en-IN', { month: 'short' }), key: `${d.getFullYear()}-${d.getMonth()}`, count: 0 }); }
    const cats: Record<string, number> = {}; const urg: Record<string, number> = {};
    requests.forEach(r => {
      const dt = new Date(r.createdAt);
      if (!isNaN(+dt)) { const m = months.find(x => x.key === `${dt.getFullYear()}-${dt.getMonth()}`); if (m) m.count += 1; }
      cats[r.category] = (cats[r.category] || 0) + 1; urg[r.urgency] = (urg[r.urgency] || 0) + 1;
    });
    return { months, cats, urg };
  }, [requests]);
  const spark = analytics.months.map(m => m.count);

  const visibleRequests = useMemo(() => requests.filter(r => {
    const q = search.trim().toLowerCase();
    return (statusFilter === 'All' || r.status === statusFilter) && (!q || `${r.itemName} ${r.category} ${r.location} ${r.status}`.toLowerCase().includes(q));
  }), [requests, search, statusFilter]);

  const visibleMatches = useMemo(() => matches.filter(m => {
    if (matchFilter === 'All') return true;
    if (matchFilter === 'Needs response') return m.scheduleStatus === 'Pending';
    return m.scheduleStatus === matchFilter;
  }), [matches, matchFilter]);

  // The NGO request a donation belongs to: first by id (exact), then by item name among active requests.
  const requestFor = (m: MatchedDonation): NgoRequest | undefined => {
    const id = m.requestId || m.scheduleRequestId;
    if (id) { const exact = requests.find(r => String(r.id) === String(id)); if (exact) return exact; }
    return requests.find(r => r.status !== 'Cancelled' && r.status !== 'Rejected' && norm(r.itemName) === norm(m.requestItem || m.itemName));
  };
  const matchUnit = (m: MatchedDonation): string => m.unit || m.quantityUnit || (m as any).quantity_unit || requestFor(m)?.unit || 'pcs';

  function change<K extends keyof typeof form>(key: K, value: (typeof form)[K]) { setForm(c => ({ ...c, [key]: value })); }

  async function submitRequest(event: FormEvent) {
    event.preventDefault(); setNotice(null);
    const qty = Number(form.quantity);
    if (form.itemName.trim().length < 2) { setNotice({ kind: 'error', text: 'Enter the item you need (at least 2 characters).' }); return; }
    if (!Number.isInteger(qty) || qty < 1 || qty > 10000) { setNotice({ kind: 'error', text: 'Quantity must be a whole number between 1 and 10000.' }); return; }
    if (form.location.trim().length < 3) { setNotice({ kind: 'error', text: 'Enter a delivery or pickup location (at least 3 characters).' }); return; }
    if (!/^\d{10}$/.test(form.phone.trim())) { setNotice({ kind: 'error', text: 'Enter a valid 10-digit phone number.' }); return; }
    setBusy(true);
    try {
      const payload = { itemName: form.itemName.trim(), category: form.category, quantity: qty, unit: form.unit, urgency: form.urgency, neededBy: form.neededBy || null, location: form.location.trim(), latitude: requestLocationPoint?.latitude ?? null, longitude: requestLocationPoint?.longitude ?? null, phone: form.phone.trim(), notes: form.notes.trim() || null };
      const result = await api<{ message?: string; request?: NgoRequest }>(editingRequest ? `/api/ngo/requests/${encodeURIComponent(editingRequest.id)}` : '/api/ngo/requests', {
        method: editingRequest ? 'PUT' : 'POST', body: JSON.stringify(payload),
      });
      if (result.request) {
        saveUnit(String(result.request.id), form.unit);
        setRequests(c => editingRequest ? c.map(r => r.id === editingRequest.id ? withUnit({ ...r, ...result.request!, unit: (result.request as any).unit || form.unit }) : r) : [{ receivedQuantity: 0, remainingQuantity: qty, ...result.request!, unit: (result.request as any).unit || form.unit }, ...c]);
      } else await loadData('silent');
      const wasEditing = !!editingRequest;
      setForm(EMPTY_FORM); setRequestLocationPoint(null); setEditingRequest(null);
      setNotice({ kind: 'success', text: result.message || (wasEditing ? 'Request updated successfully.' : 'Request submitted successfully.') });
      setSection('My Requests');
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Request could not be submitted.' }); }
    finally { setBusy(false); }
  }

  function editRequest(item: NgoRequest) {
    setEditingRequest(item);
    setForm({ itemName: item.itemName, category: item.category, quantity: String(item.quantity), unit: item.unit || 'pcs', urgency: item.urgency, neededBy: item.neededBy || '', location: item.location, phone: item.phone || '', notes: item.notes || '' });
    setRequestLocationPoint(item.latitude != null && item.longitude != null ? { latitude: Number(item.latitude), longitude: Number(item.longitude) } : null);
    setNotice(null); setSection('Create Request');
  }

  async function cancelRequest(item: NgoRequest) {
    if (!window.confirm(`Cancel the request for “${item.itemName}”?`)) return;
    setBusy(true); setNotice(null);
    try {
      const result = await api<{ message?: string }>(`/api/ngo/requests/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      setRequests(c => c.filter(r => r.id !== item.id));
      setNotice({ kind: 'success', text: result.message || 'Request cancelled.' });
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Request could not be cancelled.' }); }
    finally { setBusy(false); }
  }

  // Confirm or reject a donor's pickup schedule. The donor sees the answer on their Matches / My Donations page.
  function openRespond(match: MatchedDonation, action: 'confirm' | 'reject') { setResponding({ match, action }); setResponseNote(''); setProofFiles([]); setProofKind('Delivered'); setNgoPickupAddress(match.ngoPickupLocationAddress || ngoAddress || ''); setNgoPickupPoint(match.ngoPickupLocationLatitude != null && match.ngoPickupLocationLongitude != null ? { latitude: Number(match.ngoPickupLocationLatitude), longitude: Number(match.ngoPickupLocationLongitude) } : (ngoLatitude != null && ngoLongitude != null ? { latitude: ngoLatitude, longitude: ngoLongitude } : null)); }
  function closeRespond() { setResponding(null); setProofFiles([]); setNgoPickupPoint(null); }

  // Photos picked in the confirm window (images only, at most MAX_PROOFS).
  function onPickProofFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'));
    e.target.value = '';
    if (!chosen.length) { setNotice({ kind: 'error', text: 'Please choose image files (JPG, PNG or WebP).' }); return; }
    setProofFiles(prev => {
      const room = MAX_PROOFS - ((responding?.match.scheduleProofs || []).length) - prev.length;
      if (chosen.length > room) setNotice({ kind: 'info', text: `Only ${MAX_PROOFS} photos are allowed for one pickup.` });
      return [...prev, ...chosen.slice(0, Math.max(0, room))];
    });
  }

  // Upload one proof photo for a confirmed pickup.
  async function uploadProofFile(scheduleId: string, file: File, kind: ProofKind) {
    const image = await resizeToDataUrl(file, 1280);
    await api(`/api/ngo/pickup-requests/${encodeURIComponent(scheduleId)}/proofs`, { method: 'POST', body: JSON.stringify({ kind, image }) });
  }

  async function submitResponse(event: FormEvent) {
    event.preventDefault();
    if (!responding?.match.scheduleId) return;
    const { match, action } = responding;
    const scheduleId = match.scheduleId!;
    const files = action === 'confirm' ? proofFiles : [];
    const kind = proofKind;
    if (action === 'confirm' && (!ngoPickupAddress.trim() || !ngoPickupPoint)) { setNotice({ kind: 'error', text: 'Search and select the NGO pickup location, or use Live Location, before confirming.' }); return; }
    setBusy(true); setNotice(null);
    try {
      const result = await api<{ message?: string }>(`/api/ngo/pickup-requests/${encodeURIComponent(scheduleId)}/respond`, {
        method: 'PATCH', body: JSON.stringify({ action, note: responseNote.trim(), ...(action === 'confirm' ? { ngoPickupLocationAddress: ngoPickupAddress.trim(), ngoPickupLocationLatitude: ngoPickupPoint!.latitude, ngoPickupLocationLongitude: ngoPickupPoint!.longitude } : {}) }),
      });
      // The pickup is now confirmed (scheduled). Upload the delivery proof photos that were chosen.
      let uploaded = 0; let failed = 0; let lastError = '';
      for (const file of files) {
        try { await uploadProofFile(scheduleId, file, kind); uploaded += 1; }
        catch (err) { failed += 1; lastError = err instanceof Error ? err.message : 'Upload failed.'; }
      }
      closeRespond(); setResponseNote('');
      await loadData('silent'); // reload so fulfilled / remaining and photos update straight away
      // Start continuous GPS sharing automatically after NGO confirms the pickup.
      if (failed > 0) setNotice({ kind: 'error', text: `Pickup confirmed, but ${failed} photo${failed > 1 ? 's' : ''} could not be uploaded (${lastError}). You can add them again from the donation card.` });
      else setNotice({ kind: 'success', text: `${result.message || (action === 'confirm' ? 'Pickup confirmed. Live location sharing has started automatically.' : 'Pickup rejected.')}${uploaded ? ` ${uploaded} proof photo${uploaded > 1 ? 's' : ''} uploaded for the donor.` : ''}` });
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not send your response.' }); }
    finally { setBusy(false); }
  }

  // Add more proof photos to an already confirmed pickup (until it is marked received).
  async function onAddProofs(scheduleId: string, kind: ProofKind, e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'));
    e.target.value = '';
    if (!files.length) { setNotice({ kind: 'error', text: 'Please choose photos (JPG, PNG or WebP).' }); return; }
    setProofBusy(`${scheduleId}:${kind}`); setNotice(null);
    let uploaded = 0; let lastError = '';
    for (const file of files) {
      try { await uploadProofFile(scheduleId, file, kind); uploaded += 1; }
      catch (err) { lastError = err instanceof Error ? err.message : 'Upload failed.'; break; }
    }
    await loadData('silent');
    setProofBusy(null);
    if (lastError) setNotice({ kind: uploaded ? 'info' : 'error', text: `${uploaded ? `${uploaded} photo${uploaded > 1 ? 's' : ''} uploaded. ` : ''}${lastError}` });
    else setNotice({ kind: 'success', text: `${uploaded} photo${uploaded > 1 ? 's' : ''} uploaded. The donor can see ${uploaded > 1 ? 'them' : 'it'} in My Donations.` });
  }

  async function deleteProof(proofId: string) {
    if (!window.confirm('Remove this photo?')) return;
    setNotice(null);
    try {
      await api(`/api/ngo/proofs/${encodeURIComponent(proofId)}`, { method: 'DELETE' });
      await loadData('silent');
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not remove this photo.' }); }
  }

  // After the pickup/delivery, the NGO marks the donation as received. The donation becomes Completed.
  async function markReceived(match: MatchedDonation) {
    if (!match.scheduleId) return;
    if (!window.confirm(`Mark “${match.itemName}” (${fmtQty(match.quantity, matchUnit(match))}) as received? This completes the donation.`)) return;
    setBusy(true); setNotice(null);
    try {
      const result = await api<{ message?: string }>(`/api/ngo/pickup-requests/${encodeURIComponent(match.scheduleId)}/received`, { method: 'PATCH' });
      await loadData('silent');
      setNotice({ kind: 'success', text: result.message || 'Marked as received.' });
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not mark this donation as received.' }); }
    finally { setBusy(false); }
  }

  async function useCurrentNgoLocation() {
    if (!navigator.geolocation) { setNotice({ kind: 'error', text: 'This browser does not support GPS location.' }); return; }
    setLocationSaving(true); setNotice({ kind: 'info', text: 'Waiting for your device GPS permission…' });
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const lat = position.coords.latitude; const lon = position.coords.longitude;
        const reverse = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=en`);
        const data = await reverse.json().catch(() => ({}));
        const p = data?.features?.[0]?.properties || {};
        const suggested = [p.name, p.street, p.suburb, p.city || p.town || p.village, p.state, p.postcode, p.country].filter(Boolean).join(', ');
        if (suggested) setNgoAddress(suggested);
        const address = (suggested || ngoAddress).trim();
        if (address.length < 5) throw new Error('GPS was found, but the address could not be identified. Enter your full NGO address manually.');
        const saved = await api<{ message: string; location: { address: string; latitude: number; longitude: number } }>('/api/ngo/location', {
          method: 'PUT', body: JSON.stringify({ address, latitude: lat, longitude: lon }),
        });
        setNgoAddress(saved.location.address); setNgoLatitude(lat); setNgoLongitude(lon);
        setNotice({ kind: 'success', text: 'Your current NGO location was saved successfully.' });
      } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not save your current location.' }); }
      finally { setLocationSaving(false); }
    }, (error) => {
      setLocationSaving(false);
      setNotice({ kind: 'error', text: error.code === 1 ? 'Location permission denied. Allow location access and try again.' : 'Could not read GPS location. Please try again.' });
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  async function saveNgoLocation(e: React.FormEvent) {
    e.preventDefault();
    if (ngoAddress.trim().length < 5) { setNotice({ kind: 'error', text: 'Enter a complete NGO address including city and PIN code.' }); return; }
    setLocationSaving(true); setNotice(null);
    try {
      const point = await geocodeAddress(ngoAddress.trim());
      const result = await api<{ message: string; location: { address: string; latitude: number; longitude: number } }>('/api/ngo/location', {
        method: 'PUT', body: JSON.stringify({ address: ngoAddress.trim(), latitude: point.latitude, longitude: point.longitude }),
      });
      setNgoLatitude(point.latitude); setNgoLongitude(point.longitude);
      setNgoAddress(result.location.address);
      setNotice({ kind: 'success', text: result.message || 'NGO location saved.' });
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not save NGO location.' }); }
    finally { setLocationSaving(false); }
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* session may already be gone */ }
    window.location.href = '/';
  }

  if (loading) return <div className="nd grid min-h-screen place-items-center"><style>{CSS}</style><div className="text-center"><div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[#0F9D8A]/25 border-t-[#0F9D8A]" /><p className="text-sm text-[#5B6779]">Verifying your NGO account…</p></div></div>;

  // chart geometry
  const W = 600, H = 200, PX = 36, PY = 20;
  const maxC = Math.max(4, ...analytics.months.map(m => m.count));
  const xy = analytics.months.map((m, i) => [PX + (i * (W - PX - 14)) / 5, H - 28 - (m.count / maxC) * (H - 28 - PY)] as const);
  const linePath = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const areaPath = `${linePath} L${xy[5][0]} ${H - 28} L${xy[0][0]} ${H - 28} Z`;
  const catEntries = Object.entries(analytics.cats) as [string, number][]; const totalReq = requests.length || 1;
  const R = 52, C = 2 * Math.PI * R; let acc = 0;
  const RR = 46, RC = 2 * Math.PI * RR;
  const receivedSummary = unitTotals.map(([u, t]) => `${t.got} of ${t.need} ${u}`).join(', ');

  return <div className="nd min-h-screen">
    <style>{CSS}</style>
    <div className="flex min-h-screen">
      {mobileNav && <button aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setMobileNav(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col bg-[#0E1726] text-slate-300 transition-transform md:sticky md:top-0 md:h-screen md:translate-x-0 ${mobileNav ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-[72px] items-center justify-between border-b border-white/10 px-5">
          <button onClick={() => setSection('Dashboard')} className="flex items-center gap-3 text-left"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#0F9D8A] text-white"><HeartHandshake size={19} /></span><span><b className="dh block text-[16px] leading-none text-white">AI-Bridge</b><small className="text-[11px] text-slate-400">NGO workspace</small></span></button>
          <button className="md:hidden" onClick={() => setMobileNav(false)} aria-label="Close menu"><X size={19} /></button>
        </div>
        <nav className="flex-1 space-y-1 px-3 py-5" aria-label="NGO navigation">{NAV.map(n => { const on = section === n.label; return <button key={n.label} onClick={() => { setSection(n.label); setMobileNav(false); setNotice(null); if (n.label === 'Matched Donations') setNewMatchIds([]); }} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium transition ${on ? 'bg-white/10 text-white shadow-[inset_3px_0_0_#0F9D8A]' : 'hover:bg-white/5 hover:text-white'}`}><n.icon size={17} /><span className="flex-1">{n.label}</span>{n.label === 'My Requests' && pendingCount > 0 && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px]">{pendingCount}</span>}{n.label === 'Matched Donations' && pickupsToReview > 0 && <span className="rounded-full bg-[#F59E0B] px-2 py-0.5 text-[10px] font-bold text-[#0E1726]">{pickupsToReview} to review</span>}{n.label === 'Matched Donations' && newMatchIds.length > 0 && pickupsToReview === 0 && <span className="rounded-full bg-[#F26B1D] px-2 py-0.5 text-[10px] text-white">{newMatchIds.length} new</span>}{on && <ChevronRight size={14} />}</button>; })}</nav>
        <div className="border-t border-white/10 p-4">
          <div className="mb-3 rounded-lg bg-white/5 p-3"><div className="flex items-center gap-2 text-xs text-white"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" />System online</div><p className="mt-1 text-[11px] text-slate-400">{lastSync ? `Synced ${lastSync.toLocaleTimeString('en-IN')}` : 'Syncing…'}</p></div>
          <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition hover:bg-red-500/10 hover:text-red-300"><LogOut size={17} /> Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-[#D9DFE7] bg-white/90 px-4 backdrop-blur sm:px-7">
          <div className="flex min-w-0 items-center gap-3"><button onClick={() => setMobileNav(true)} className="rounded-lg p-2 hover:bg-slate-100 md:hidden" aria-label="Open menu"><Menu size={20} /></button><div className="min-w-0"><p className="text-[11px] text-[#5B6779]">NGO portal</p><h1 className="dh truncate text-xl font-bold">{section}</h1></div></div>
          <div className="flex items-center gap-3">
            <span className="hidden text-right text-[11px] leading-4 text-[#5B6779] md:block"><b className="dh block text-sm tabular-nums text-[#0E1726]">{now.toLocaleTimeString('en-IN')}</b>{now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            <button title="Refresh" onClick={() => void loadData('manual')} disabled={refreshing} className="ghost p-2.5"><RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} /></button>
            <button onClick={() => { setSection('Matched Donations'); setNewMatchIds([]); }} className="ghost relative p-2.5" title="Donations"><Bell size={17} />{(newMatchIds.length > 0 || pickupsToReview > 0) && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#F26B1D]" />}</button>
            <div className="flex items-center gap-2"><div className="grid h-9 w-9 place-items-center rounded-lg bg-[#0E1726] text-xs font-bold text-white">{initials(user?.displayName || 'NGO')}</div><div className="hidden sm:block"><p className="max-w-[130px] truncate text-xs font-semibold">{user?.displayName || 'NGO account'}</p><p className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600"><ShieldCheck size={11} /> Verified NGO</p></div></div>
          </div>
        </header>

        <div className="w-full min-w-0 max-w-none p-3 sm:p-5 lg:p-7">
          {notice && <div role="status" className={`mb-5 flex items-start gap-3 rounded-lg border p-3.5 text-sm ${notice.kind === 'error' ? 'border-red-200 bg-red-50 text-red-700' : notice.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-sky-200 bg-sky-50 text-sky-700'}`}>{notice.kind === 'error' ? <AlertCircle size={17} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={17} className="mt-0.5 shrink-0" />}<span className="flex-1">{notice.text}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={16} /></button></div>}

          {section === 'Dashboard' && <>
            <section className="grid-bg relative overflow-hidden rounded-xl bg-[#0E1726] p-6 text-white sm:p-9">
              <div className="scan" />
              <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
                <div className="max-w-xl"><p className="inline-flex items-center gap-2 text-xs text-slate-300"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" /> Live request tracker</p>
                  <h2 className="dh mt-3 text-3xl font-bold leading-tight sm:text-4xl">Welcome, {user?.displayName || 'NGO'}.</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-300">{receivedSummary ? `Received so far: ${receivedSummary}. ` : ''}Create clear requests and follow every donation that comes in.</p>
                  <div className="mt-6 flex flex-wrap gap-3"><button onClick={() => { setSection('Create Request'); setNotice(null); }} className="btn inline-flex items-center gap-2 px-5 py-3 text-sm"><Plus size={17} /> Create a request</button><button onClick={() => setSection('Matched Donations')} className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-5 py-3 text-sm font-semibold hover:bg-white/10"><HandHeart size={17} /> View donations{pickupsToReview > 0 ? ` · ${pickupsToReview} pickup${pickupsToReview > 1 ? 's' : ''} to review` : ''}</button></div></div>
                <div className="grid grid-cols-2 gap-3 sm:w-[320px]">{[['Open requests', openCount], ['Fulfilled', overallPct]].map(([l, v], i) => <div key={l as string} className="rounded-lg border border-white/10 bg-white/5 p-3"><p className="text-[11px] text-slate-400">{l}</p><p className="dh text-2xl font-bold tabular-nums">{v}{i === 1 ? '%' : ''}</p></div>)}</div>
              </div>
            </section>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Total requests" value={requests.length} hint="From your account" icon={ClipboardList} color="#0F9D8A" series={spark} />
              <Kpi label="Awaiting review" value={pendingCount} hint="Submitted and pending" icon={Clock3} color="#F59E0B" series={spark} />
              <Kpi label="Approved requests" value={approvedCount} hint="Open to donors" icon={CheckCircle2} color="#2F5BEA" series={spark} />
              <Kpi label="Donations received" value={matches.length} hint="Pledged or matching" icon={HeartHandshake} color="#F26B1D" series={spark} />
            </div>

            <div className="mt-5 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
              <section className="panel p-5">
                <div className="flex items-start justify-between"><div><h3 className="dh text-lg font-bold">Request activity</h3><p className="text-xs text-[#5B6779]">Requests created per month, last 6 months</p></div><span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700"><Activity size={13} /> Live</span></div>
                <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Requests per month" className="mt-3 h-[220px] w-full">
                  <defs><linearGradient id="nar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0F9D8A" stopOpacity=".28" /><stop offset="1" stopColor="#0F9D8A" stopOpacity="0" /></linearGradient></defs>
                  {[0, 1, 2, 3].map(i => { const y = PY + (i * (H - 28 - PY)) / 3; return <g key={i}><line x1={PX} x2={W - 8} y1={y} y2={y} stroke="#E4E9F0" strokeDasharray="3 5" /><text x={PX - 8} y={y + 3} textAnchor="end" fontSize="10" fill="#8A96A8">{Math.round(maxC * (1 - i / 3))}</text></g>; })}
                  {analytics.months.map((m, i) => <rect key={m.key} x={xy[i][0] - 11} y={xy[i][1]} width="22" height={H - 28 - xy[i][1]} rx="3" fill="#0E1726" opacity=".07" className="bar-anim" style={{ animationDelay: `${i * 90}ms` }} />)}
                  <path d={areaPath} fill="url(#nar)" />
                  <path d={linePath} fill="none" stroke="#0F9D8A" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="line-anim" style={{ ['--len' as any]: 900 }} />
                  {xy.map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="4.5" fill="#fff" stroke="#0F9D8A" strokeWidth="2.5"><title>{`${analytics.months[i].label}: ${analytics.months[i].count} request(s)`}</title></circle><text x={x} y={H - 8} textAnchor="middle" fontSize="10" fill="#5B6779">{analytics.months[i].label}</text></g>)}
                </svg>
              </section>

              <section className="panel p-5">
                <h3 className="dh text-lg font-bold">Fulfillment</h3><p className="text-xs text-[#5B6779]">Received against requested, per unit</p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-6">
                  <svg viewBox="0 0 120 120" className="h-36 w-36 -rotate-90"><circle cx="60" cy="60" r={RR} fill="none" stroke="#EDF0F4" strokeWidth="14" /><circle cx="60" cy="60" r={RR} fill="none" stroke="#0F9D8A" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${(overallPct / 100) * RC} ${RC}`} className="line-anim" style={{ ['--len' as any]: (overallPct / 100) * RC }} /><text x="60" y="60" transform="rotate(90 60 60)" textAnchor="middle" dominantBaseline="middle" fontSize="24" fontWeight="700" fill="#0E1726">{overallPct}%</text></svg>
                  <div className="space-y-2 text-xs">{unitTotals.length === 0 ? <p className="text-[#5B6779]">No active requests yet.</p> : unitTotals.map(([u, t]) => <p key={u}><b className="dh text-lg tabular-nums">{t.got}</b><span className="text-[#5B6779]"> of {t.need} {u} received</span><br /><span className="text-[11px] text-[#5B6779]">{Math.max(0, t.need - t.got)} {u} still needed</span></p>)}</div>
                </div>
              </section>

              <section className="panel p-5">
                <h3 className="dh text-lg font-bold">Requests by category</h3><p className="text-xs text-[#5B6779]">Share of your requests</p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-6">
                  <svg viewBox="0 0 140 140" className="h-32 w-32 -rotate-90"><circle cx="70" cy="70" r={R} fill="none" stroke="#EDF0F4" strokeWidth="18" />
                    {catEntries.map(([c, n]) => { const len = (n / totalReq) * C; const el = <circle key={c} cx="70" cy="70" r={R} fill="none" stroke={CAT_COLORS[c] || '#94A3B8'} strokeWidth="18" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} className="line-anim" style={{ ['--len' as any]: len }} />; acc += len; return el; })}
                    <text x="70" y="70" transform="rotate(90 70 70)" textAnchor="middle" dominantBaseline="middle" fontSize="24" fontWeight="700" fill="#0E1726">{requests.length}</text></svg>
                  <div className="space-y-2 text-xs">{CATEGORIES.map(c => <div key={c} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: CAT_COLORS[c] }} /><span className="w-20">{c}</span><b className="tabular-nums">{analytics.cats[c] || 0}</b></div>)}</div>
                </div>
              </section>

              <section className="panel p-5">
                <h3 className="dh text-lg font-bold">Urgency</h3><p className="text-xs text-[#5B6779]">How urgent your requests are</p>
                <div className="mt-4 space-y-4">{URGENCIES.map(u => { const n = analytics.urg[u] || 0; return <div key={u}><div className="mb-1 flex justify-between text-xs"><Urgency value={u} /><b className="tabular-nums">{n}</b></div><div className="h-2 overflow-hidden rounded-full bg-[#EDF0F4]"><div className="h-full rounded-full transition-all duration-1000" style={{ width: `${(n / totalReq) * 100}%`, background: URG_COLORS[u] }} /></div></div>; })}</div>
              </section>

              <section className="panel p-5">
                <div className="flex items-center justify-between"><div><h3 className="dh text-lg font-bold">Recent requests</h3><p className="text-xs text-[#5B6779]">With fulfillment progress</p></div><button onClick={() => setSection('My Requests')} className="text-xs font-semibold text-[#0F9D8A]">View all <ArrowUpRight size={13} className="inline" /></button></div>
                {requests.length === 0 ? <Empty icon={ClipboardList} title="No requests yet" detail="Create your first request. Saved requests appear here." action="Create request" onAction={() => setSection('Create Request')} />
                  : <div className="mt-4 space-y-2.5">{requests.slice(0, 4).map(r => <div key={r.id} className="flex items-center gap-3 rounded-lg border border-[#E4E9F0] p-3"><span className="h-9 w-1 rounded-full" style={{ background: CAT_COLORS[r.category] || '#94A3B8' }} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{r.itemName}</p><p className="text-xs text-[#5B6779]">{r.category} · Asked {fmtQty(r.quantity, r.unit)} · {dateLabel(r.createdAt)}</p></div><Progress got={received(r)} total={r.quantity} unit={r.unit} /><Status value={r.status} /></div>)}</div>}
              </section>

              <section className="panel p-5">
                <div className="flex items-center justify-between"><div><h3 className="dh text-lg font-bold">Latest donations</h3><p className="text-xs text-[#5B6779]">Pledged to you or matching your needs</p></div><button onClick={() => setSection('Matched Donations')} className="text-xs font-semibold text-[#0F9D8A]">View all <ArrowUpRight size={13} className="inline" /></button></div>
                {matches.length === 0 ? <Empty icon={PackageSearch} title="No donations yet" detail="When donors pledge to your requests or donate matching items, they appear here." />
                  : <div className="mt-4 space-y-2.5">{matches.slice(0, 4).map(m => <div key={m.id} className={`flex items-center gap-3 rounded-lg border border-[#E4E9F0] p-3 ${newMatchIds.includes(m.id) ? 'flash' : ''}`}><span className="h-9 w-1 rounded-full" style={{ background: CAT_COLORS[m.category] || '#94A3B8' }} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{m.itemName}</p><p className="text-xs text-[#5B6779]">{m.category} · Qty {fmtQty(m.quantity, matchUnit(m))}</p></div>{m.scheduleStatus === 'Pending' ? <span className="inline-flex whitespace-nowrap rounded-md bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-800">Pickup to review</span> : <Status value={m.status} />}</div>)}</div>}
              </section>
            </div>
          </>}

          {section === 'Create Request' && <section className="panel w-full max-w-none p-5 sm:p-6 lg:p-8">
            <h2 className="dh text-2xl font-bold">{editingRequest ? 'Edit donation request' : 'Create donation request'}</h2><p className="mt-1 text-sm text-[#5B6779]">{editingRequest ? 'Update the details of your existing request.' : 'Describe the items your organization currently needs.'}</p>
            <form onSubmit={submitRequest} className="mt-6 space-y-5">
              <Field label="Item needed"><input required list="item-suggest" maxLength={180} value={form.itemName} onChange={e => { const v = e.target.value; change('itemName', v); const cat = ITEM_SUGGEST[v]; if (cat) { change('category', cat); change('unit', unitFor(v)); } }} placeholder="Choose from the list or type your own" className="field" /><datalist id="item-suggest">{Object.keys(ITEM_SUGGEST).map(i => <option key={i} value={i} />)}</datalist></Field>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Category"><select value={form.category} onChange={e => change('category', e.target.value)} className="field">{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></Field>
                <Field label="Quantity required"><input required type="number" min="1" max="10000" value={form.quantity} onChange={e => change('quantity', e.target.value)} className="field" /></Field>
                <Field label="Unit"><select value={form.unit} onChange={e => change('unit', e.target.value)} className="field">{UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select></Field>
                <Field label="Urgency"><select value={form.urgency} onChange={e => change('urgency', e.target.value as typeof URGENCIES[number])} className="field">{URGENCIES.map(u => <option key={u}>{u}</option>)}</select></Field>
              </div>
              <Field label="Needed by (optional)"><input type="date" min={new Date().toISOString().slice(0, 10)} value={form.neededBy} onChange={e => change('neededBy', e.target.value)} className="field" /></Field>
              <div className="rounded-xl border border-[#D9DFE7] bg-white p-4 sm:p-5">
                <NgoPickupLocationPicker
                  address={form.location}
                  onAddressChange={value => change('location', value)}
                  point={requestLocationPoint}
                  onPointChange={setRequestLocationPoint}
                />
                <p className="mt-2 text-[10px] text-[#5B6779]">Use Live Location or select an address suggestion to save accurate map coordinates with this request.</p>
              </div>
              <Field label="Phone number"><input required type="tel" inputMode="numeric" pattern="[0-9]{10}" minLength={10} maxLength={10} value={form.phone} onChange={e => change('phone', e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="Enter 10-digit phone number" className="field" /></Field>
              <Field label="Notes (optional)"><textarea rows={4} maxLength={2000} value={form.notes} onChange={e => change('notes', e.target.value)} placeholder="Sizes, quality requirements, intended use…" className="field resize-y" /></Field>
              <div className="flex flex-col-reverse justify-end gap-3 border-t border-[#E4E9F0] pt-5 sm:flex-row"><button type="button" className="ghost px-4 py-2.5" onClick={() => { setForm(EMPTY_FORM); setRequestLocationPoint(null); setEditingRequest(null); setSection(editingRequest ? 'My Requests' : 'Dashboard'); }}>Cancel</button><button disabled={busy} className="btn inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm">{busy ? <RefreshCw size={16} className="animate-spin" /> : editingRequest ? <Check size={16} /> : <Plus size={16} />}{busy ? (editingRequest ? 'Saving…' : 'Submitting…') : (editingRequest ? 'Save changes' : 'Submit request')}</button></div>
            </form>
          </section>}

          {section === 'My Requests' && <section className="panel p-5 sm:p-7">
            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center"><div><h2 className="dh text-xl font-bold">My requests</h2><p className="text-xs text-[#5B6779]">{requests.length} total · refreshes every 30 seconds</p></div>
              <div className="flex flex-col gap-2 sm:flex-row"><div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search requests" className="field !pl-9 sm:w-56" /></div>
                <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="field sm:w-40"><option>All</option>{(['Pending', 'Approved', 'Rejected', 'Fulfilled', 'Cancelled'] as RequestStatus[]).map(s => <option key={s}>{s}</option>)}</select></div></div>
            {visibleRequests.length === 0 ? <div className="mt-6"><Empty icon={ClipboardList} title={requests.length ? 'No requests match these filters' : 'No requests submitted'} detail={requests.length ? 'Try another search or status filter.' : 'Your submitted requests will appear here.'} action={!requests.length ? 'Create request' : undefined} onAction={() => setSection('Create Request')} /></div>
              : <div className="mt-5 overflow-x-auto"><table className="w-full min-w-[980px] text-left text-sm"><thead><tr className="border-b border-[#D9DFE7] text-[11px] text-[#5B6779]"><th className="pb-3 font-semibold">Item</th><th className="pb-3 font-semibold">Category</th><th className="pb-3 font-semibold">Requested</th><th className="pb-3 font-semibold">Fulfilled / remaining</th><th className="pb-3 font-semibold">Urgency</th><th className="pb-3 font-semibold">Needed by</th><th className="pb-3 font-semibold">Status</th><th className="pb-3 font-semibold">Action</th></tr></thead>
                <tbody>{visibleRequests.map(r => <tr key={r.id} className="border-b border-[#EDF0F4]"><td className="py-3.5 pr-3"><p className="font-semibold">{r.itemName}</p><p className="mt-0.5 flex items-center gap-1 text-xs text-[#5B6779]"><MapPin size={11} />{r.location}</p></td><td className="py-3.5"><span className="mr-2 inline-block h-2 w-2 rounded-sm" style={{ background: CAT_COLORS[r.category] || '#94A3B8' }} />{r.category}</td><td className="whitespace-nowrap py-3.5 pr-4 font-semibold tabular-nums">{fmtQty(r.quantity, r.unit)}</td><td className="py-3.5 pr-4"><Progress got={received(r)} total={r.quantity} unit={r.unit} /></td><td className="py-3.5"><Urgency value={r.urgency} /></td><td className="whitespace-nowrap py-3.5 text-[#5B6779]">{dateLabel(r.neededBy)}</td><td className="py-3.5"><Status value={r.status} /></td><td className="py-3.5"><div className="flex items-center gap-1.5">{['Pending', 'Approved', 'Fulfilled'].includes(r.status) && <button disabled={busy} onClick={() => editRequest(r)} className="inline-flex items-center gap-1 rounded-md border border-[#D9DFE7] px-2.5 py-1.5 text-xs font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"><Check size={13} />Edit</button>}{r.status === 'Pending' && received(r) === 0 ? <button disabled={busy} onClick={() => void cancelRequest(r)} className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"><Trash2 size={13} />Cancel</button> : null}</div></td></tr>)}</tbody></table></div>}
          </section>}

          {section === 'Matched Donations' && <section className="panel p-5 sm:p-7">
            <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end"><div><h2 className="dh text-xl font-bold">Matched donations</h2><p className="text-xs text-[#5B6779]">Donations pledged to your requests, and open donations matching your categories. When a donor schedules a pickup, confirm it (you can attach delivery proof photos) or reject it here. Updates live.</p></div>
              <div className="flex gap-2"><select value={matchFilter} onChange={e => setMatchFilter(e.target.value as typeof matchFilter)} className="field sm:w-44"><option>All</option><option>Needs response</option><option>Confirmed</option><option>Rejected</option></select><button className="ghost inline-flex items-center gap-2 px-3.5 py-2.5" onClick={() => void loadData('manual')} disabled={refreshing}><RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />Refresh</button></div></div>
            {matches.length === 0 ? <div className="mt-6"><Empty icon={HeartHandshake} title="No donations yet" detail="Donations appear here as soon as a donor pledges to one of your requests or donates an item in a category you requested." action="Create request" onAction={() => setSection('Create Request')} /></div>
              : visibleMatches.length === 0 ? <div className="mt-6"><Empty icon={PackageSearch} title="Nothing for this filter" detail="Try another filter to see more donations." /></div>
              : <div className="mt-6 grid gap-4 lg:grid-cols-2">{visibleMatches.map(m => { const ss = m.scheduleStatus; const hasSchedule = !!m.scheduleId && !!ss; const proofs = m.scheduleProofs || []; const req = requestFor(m); const mu = matchUnit(m); const isReceived = !!m.scheduleReceivedAt; return <article key={m.id} className={`rounded-xl border border-[#D9DFE7] p-5 ${newMatchIds.includes(m.id) ? 'flash' : ''}`} style={{ borderLeft: `4px solid ${CAT_COLORS[m.category] || '#94A3B8'}` }}>
                <div className="flex items-start justify-between gap-3"><div><p className={`text-xs font-semibold ${m.matchType === 'pledged' ? 'text-[#0F9D8A]' : 'text-[#F26B1D]'}`}>{m.matchType === 'pledged' ? `Pledged to your request${m.requestItem ? `: ${m.requestItem}` : ''}` : 'Category match'}</p><h3 className="dh mt-1 text-xl font-bold">{m.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">{m.category} · {m.condition || 'Condition not specified'}</p></div><Status value={m.status} /></div>
                <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-[#F6F8FB] p-3 text-xs"><div><p className="text-[#5B6779]">Donor is giving</p><p className="dh mt-1 text-xl font-bold">{fmtQty(m.quantity, mu)}</p></div><div><p className="text-[#5B6779]">Pickup date</p><p className="mt-1 font-semibold">{dateLabel(m.pickupDate)}</p></div>
                  {req && <div className="col-span-2 border-t border-[#E4E9F0] pt-3">
                    <p className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[#5B6779]"><span>Your request for {req.itemName}: asked {fmtQty(req.quantity, req.unit)}</span><Status value={req.status} /></p>
                    <Progress got={received(req)} total={req.quantity} unit={req.unit} />
                    {hasSchedule && ss === 'Pending' && <p className="mt-2 text-[10px] text-[#B45309]">This donation is added to “fulfilled” once you confirm its pickup.</p>}
                  </div>}
                  <div className="col-span-2"><p className="text-[#5B6779]">Donor pickup location</p><p className="mt-1 flex items-start gap-1.5 font-semibold"><MapPin size={13} className="mt-0.5 shrink-0 text-slate-400" />{m.pickupAddress}</p>
                    {m.pickupLatitude != null && m.pickupLongitude != null ? <div className="mt-3 overflow-hidden rounded-lg border border-[#D9DFE7]"><GeoMap center={{ latitude: Number(m.pickupLatitude), longitude: Number(m.pickupLongitude) }} markers={[]} height={210} centerLabel="Donor pickup location"/></div> : <p className="mt-2 text-[10px] text-amber-700">Donor coordinates were not shared for this donation.</p>}
                  </div></div>

                {hasSchedule && <div className={`mt-3 rounded-lg border p-4 text-xs ${ss === 'Pending' ? 'border-amber-200 bg-amber-50 text-amber-900' : ss === 'Confirmed' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
                  <p className="flex items-center gap-2 font-semibold"><CalendarClock size={14} />{ss === 'Pending' ? 'Donor scheduled a pickup · waiting for your response' : ss === 'Confirmed' ? (isReceived ? 'Pickup completed · marked as received' : 'Pickup confirmed and scheduled') : 'You rejected this pickup'}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <div className="sm:col-span-3"><p className="opacity-70">Pickup location</p><p className="font-semibold">{m.schedulePickupAddress}</p></div>
                    <div><p className="opacity-70">Date</p><p className="font-semibold">{dateLabel(m.schedulePickupDate)}</p></div>
                    <div><p className="opacity-70">Time</p><p className="inline-flex items-center gap-1 font-semibold"><Clock3 size={12} />{timeLabel(m.schedulePickupTime)}</p></div>
                  </div>
                  {m.scheduleNote && <p className="mt-2 opacity-80">Donor note: {m.scheduleNote}</p>}
                  {ss !== 'Pending' && m.scheduleResponseNote && <p className="mt-2 opacity-80">Your note: {m.scheduleResponseNote}</p>}
                  {ss !== 'Pending' && m.scheduleRespondedAt && <p className="mt-1 opacity-70">Answered {dateLabel(m.scheduleRespondedAt)}</p>}
                  {ss === 'Confirmed' && <div className="mt-3 border-t border-emerald-200 pt-3">
                    <p className="flex items-center gap-2 font-semibold"><Camera size={14} /> Delivery proof photos ({proofs.length}/{MAX_PROOFS})</p>
                    <p className="mt-1 opacity-80">{isReceived ? 'These photos are visible to the donor in My Donations.' : 'The donor sees these photos in My Donations → View details.'}</p>
                    {proofs.length === 0 ? <p className="mt-2 opacity-80">No photos uploaded yet.</p>
                      : <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">{proofs.map(p => <div key={p.id} className="relative overflow-hidden rounded-lg border border-emerald-200 bg-white">
                        <a href={`${API_BASE}/api/proofs/${p.id}/image`} target="_blank" rel="noreferrer" className="group block"><img src={`${API_BASE}/api/proofs/${p.id}/image`} alt={`${p.kind} photo`} loading="lazy" className="h-24 w-full object-cover transition group-hover:opacity-90" /><span className="block px-2 py-1 text-[10px] font-semibold text-emerald-800">{p.kind === 'Pickup' ? 'Pickup photo' : 'Delivery photo'} · {dateLabel(p.createdAt)}</span></a>
                        {!isReceived && <button type="button" onClick={() => void deleteProof(p.id)} aria-label="Remove photo" className="absolute right-1 top-1 rounded bg-white/90 p-1 text-rose-600 hover:bg-white"><Trash2 size={12} /></button>}
                      </div>)}</div>}
                    {!isReceived && proofs.length < MAX_PROOFS && m.scheduleId && <div className="mt-3 grid grid-cols-2 gap-2">{(['Pickup', 'Delivered'] as const).map(kind => { const key = `${m.scheduleId}:${kind}`; const working = proofBusy === key; return <label key={kind} className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-emerald-300 bg-white px-3 py-2.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-50 ${working ? 'pointer-events-none opacity-60' : ''}`}><Camera size={14} />{working ? 'Uploading…' : `Add ${kind === 'Pickup' ? 'pickup' : 'delivery'} photos`}<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" onChange={e => void onAddProofs(m.scheduleId!, kind, e)} /></label>; })}</div>}
                    {isReceived ? <p className="mt-3 flex items-center gap-1.5 font-semibold"><CheckCircle2 size={14} /> You marked this as received on {dateLabel(m.scheduleReceivedAt)}</p>
                      : <button disabled={busy} onClick={() => void markReceived(m)} className="btn mt-3 inline-flex w-full items-center justify-center gap-2 px-4 py-2.5 text-xs"><Check size={14} /> Mark as received</button>}
                  </div>}
                  {ss === 'Pending' && <div className="mt-3 flex flex-col gap-2 sm:flex-row"><button disabled={busy} onClick={() => openRespond(m, 'confirm')} className="btn inline-flex flex-1 items-center justify-center gap-2 px-4 py-2.5 text-xs"><Check size={14} /> Confirm pickup</button><button disabled={busy} onClick={() => openRespond(m, 'reject')} className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-rose-200 bg-white px-4 py-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"><XCircle size={14} /> Reject</button></div>}
                </div>}
              </article>; })}</div>}

            {responding && <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitResponse} className="my-auto w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className={`text-xs font-semibold ${responding.action === 'confirm' ? 'text-[#0F9D8A]' : 'text-rose-600'}`}>{responding.action === 'confirm' ? 'Confirm & schedule pickup' : 'Reject pickup'}</p><h3 className="dh mt-1 text-xl font-bold">{responding.match.itemName} · {fmtQty(responding.match.quantity, matchUnit(responding.match))}</h3><p className="mt-1 text-xs text-[#5B6779]">{dateLabel(responding.match.schedulePickupDate)} at {timeLabel(responding.match.schedulePickupTime)} · {responding.match.schedulePickupAddress}</p></div><button type="button" onClick={closeRespond} className="rounded-lg p-2 hover:bg-slate-100" aria-label="Close"><X size={18} /></button></div>
              {responding.action === 'confirm' && <div className="mt-5 rounded-xl border border-[#D9DFE7] p-3">
                <div><p className="flex items-center gap-2 text-xs font-bold"><MapPin size={14} className="text-[#0F9D8A]" /> Select NGO destination</p>
                  <p className="mt-1 text-[11px] text-[#5B6779]">Choose where the NGO will take the parcel after collecting it from the donor. Select the destination from the address suggestions or use Live Location. This destination will appear in the donor's My Donations after confirmation.</p></div>
                <NgoPickupLocationPicker address={ngoPickupAddress} onAddressChange={setNgoPickupAddress} point={ngoPickupPoint} onPointChange={setNgoPickupPoint}/>
              </div>}
              <div className="mt-5"><Field label={responding.action === 'confirm' ? 'Message to the donor (optional)' : 'Reason for rejecting (optional)'}><textarea rows={3} maxLength={300} value={responseNote} onChange={e => setResponseNote(e.target.value)} placeholder={responding.action === 'confirm' ? 'Who will collect, any instructions…' : 'For example: nobody is available at that time, please pick another day.'} className="field resize-y" /></Field></div>

              {responding.action === 'confirm' && <div className="mt-4 rounded-lg border border-dashed border-[#9AA5B5] bg-[#F6F8FB] p-4">
                <p className="flex items-center gap-2 text-xs font-semibold"><Camera size={14} className="text-[#0F9D8A]" /> Delivery proof photos (optional, up to {MAX_PROOFS})</p>
                <p className="mt-1 text-[11px] leading-4 text-[#5B6779]">Add pickup or delivery related photos as proof. After you confirm, the donor sees them in My Donations → View details.</p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <select value={proofKind} onChange={e => setProofKind(e.target.value as ProofKind)} className="field sm:w-44" aria-label="Photo type"><option value="Delivered">Delivery photos</option><option value="Pickup">Pickup photos</option></select>
                  <label className="ghost inline-flex flex-1 cursor-pointer items-center justify-center gap-2 px-3 py-2.5"><Plus size={14} /> Choose photos<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" onChange={onPickProofFiles} /></label>
                </div>
                {proofFiles.length > 0 && <ul className="mt-3 space-y-1.5">{proofFiles.map((f, i) => <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-md border border-[#E4E9F0] bg-white px-2.5 py-1.5 text-[11px]"><span className="flex min-w-0 items-center gap-1.5"><Camera size={12} className="shrink-0 text-[#0F9D8A]" /><span className="truncate">{f.name}</span><span className="shrink-0 text-[#5B6779]">{(f.size / 1024).toFixed(0)} KB</span></span><button type="button" onClick={() => setProofFiles(prev => prev.filter((_, idx) => idx !== i))} aria-label="Remove photo" className="shrink-0 rounded p-0.5 text-rose-600 hover:bg-rose-50"><X size={13} /></button></li>)}</ul>}
              </div>}

              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={closeRespond} className="ghost px-4 py-3">Cancel</button><button disabled={busy} className={`inline-flex items-center justify-center gap-2 px-5 py-3 text-sm ${responding.action === 'confirm' ? 'btn' : 'rounded-lg bg-rose-600 font-semibold text-white hover:bg-rose-700 disabled:opacity-50'}`}>{busy ? (responding.action === 'confirm' && proofFiles.length ? 'Confirming & uploading…' : 'Sending…') : responding.action === 'confirm' ? 'Confirm & mark scheduled' : 'Reject pickup'}</button></div>
              <p className="mt-3 text-[11px] text-[#5B6779]">{responding.action === 'confirm' ? 'Confirming marks the pickup as scheduled and adds this donation to the fulfilled quantity of your request. ' : ''}The donor sees your answer on their Matches and My Donations pages.</p></form></div>}
          </section>}

          {section === 'Settings' && <section className="panel w-full max-w-none p-5 sm:p-6 lg:p-8">
            <h2 className="dh text-xl font-bold">Settings</h2><p className="mt-1 text-xs text-[#5B6779]">Your signed-in NGO account</p>
            <div className="mt-6 flex items-center gap-4 border-b border-[#E4E9F0] pb-6"><span className="grid h-14 w-14 place-items-center rounded-xl bg-[#0E1726] text-xl font-bold text-white">{initials(user?.displayName || 'NGO')}</span><div className="min-w-0"><p className="truncate font-semibold">{user?.displayName}</p><p className="truncate text-xs text-[#5B6779]">{user?.email}</p></div><span className="ml-auto rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">Session verified</span></div>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">{[[CircleUserRound, 'Display name', user?.displayName || '—'], [Mail, 'Email address', user?.email || '—'], [ShieldCheck, 'Account role', 'NGO'], [Clock3, 'Last sync', lastSync ? lastSync.toLocaleTimeString('en-IN') : '—']].map(([Icon, l, v]) => { const I = Icon as React.ElementType; return <div key={l as string} className="flex items-center gap-3 rounded-lg border border-[#E4E9F0] p-4"><span className="grid h-10 w-10 place-items-center rounded-lg bg-[#E6F5F3] text-[#0F9D8A]"><I size={18} /></span><div className="min-w-0"><p className="text-[11px] text-[#5B6779]">{l as string}</p><p className="truncate text-sm font-semibold">{v as string}</p></div></div>; })}</div>
            <form onSubmit={saveNgoLocation} className="mt-7 rounded-xl border border-[#D9DFE7] p-4 sm:p-5">
              <div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#E6F5F3] text-[#0F9D8A]"><MapPin size={19} /></span><div><h3 className="text-sm font-bold">NGO base location</h3><p className="mt-1 text-[11px] leading-5 text-[#5B6779]">Enter your organization address once. It will be used to calculate distance and show your NGO marker to donors.</p></div></div>
              <label className="mt-4 block text-xs font-semibold">Organization address<input value={ngoAddress} onChange={e => setNgoAddress(e.target.value)} maxLength={300} minLength={5} placeholder="Building, street, city, state, PIN code" className="field mt-1.5" required /></label>
              {ngoLatitude != null && ngoLongitude != null && <><p className="mt-2 text-[10px] text-[#5B6779]">Saved coordinates: {ngoLatitude.toFixed(5)}, {ngoLongitude.toFixed(5)}</p><div className="mt-3 overflow-hidden rounded-xl"><GeoMap center={{ latitude: ngoLatitude, longitude: ngoLongitude }} markers={[]} height={220} /></div></>}
              <div className="mt-4 flex flex-wrap gap-2"><button type="button" disabled={locationSaving} onClick={() => void useCurrentNgoLocation()} className="inline-flex items-center gap-2 rounded-lg border border-[#D9DFE7] px-4 py-2.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"><MapPin size={14} />Use current GPS location</button><button disabled={locationSaving} className="btn inline-flex items-center gap-2 px-4 py-2.5 text-xs">{locationSaving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}{locationSaving ? 'Saving location…' : 'Find on map & save address'}</button></div>
              <p className="mt-2 text-[10px] text-[#5B6779]">Your location is shared with donors only as your NGO base point. Live pickup tracking remains a separate, opt-in feature.</p>
            </form>
            <button onClick={logout} className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-100"><LogOut size={16} /> Sign out securely</button>
          </section>}

          <footer className="mt-10 flex flex-col justify-between gap-2 border-t border-[#D9DFE7] pt-5 text-[11px] text-[#5B6779] sm:flex-row"><span>© 2026 AI-Bridge Network · Smart Donation & Auto-Cataloguing Hub</span><span className="inline-flex items-center gap-1"><ShieldCheck size={12} /> Protected NGO workspace</span></footer>
        </div>
      </main>
    </div>
  </div>;
}