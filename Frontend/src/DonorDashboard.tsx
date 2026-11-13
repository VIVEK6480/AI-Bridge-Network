import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, PackagePlus, ScanLine, HeartHandshake, History, UserRound, LogOut, Bell, Search,
  ArrowUpRight, CheckCircle2, Truck, Leaf, Menu, X, ChevronRight, CircleHelp, ShieldCheck, Activity, Boxes,
  GitMerge, Phone, MapPin, CalendarClock, Building2, Clock, Camera, Trash2, RefreshCw,
  PenLine, ImagePlus, Video, Mic, Sparkles, Gauge, Eye
} from 'lucide-react';

type Role = 'donor' | 'ngo' | 'admin';
type User = { id: string; email: string; role: Role; displayName: string };
type Notice = { type: 'success' | 'error' | 'info'; text: string };
// "AI Item Scanner" is merged into "Donate Items": one page, four ways to fill the same donation manifest.
// "Delivery Proof" page was removed: proof photos are uploaded by the NGO and shown in My Donations > View details.
type Section = 'Overview' | 'Donate Items' | 'My Donations' | 'NGO Requests' | 'Matches' | 'Profile & Settings';
type InputMode = 'manual' | 'upload' | 'camera' | 'speech';

const API_BASE = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');

type GeoPoint = { latitude: number; longitude: number; label: string; detail?: string };
type LatLng = { latitude: number; longitude: number };

type AddressHit = { address: string; latitude: number; longitude: number };

// ---------------------------------------------------------------------------
// LIVE LOCATION (fast + accurate)
//
// Old behaviour: it waited up to 30 seconds for a 75 m GPS fix. A laptop/desktop has no GPS chip and
// usually reports about 50-150 m, so it always waited the full 30 seconds.
//
// New behaviour:
//   1. The FIRST usable fix is shown on the map immediately and its address is looked up right away
//      (about 1-2 seconds in total).
//   2. The browser keeps refining in the background. A clearly better fix (25% more accurate)
//      updates the map pin and the address again.
//   3. It finishes as soon as ONE of these happens:
//        - accuracy is 40 m or better (real GPS lock),
//        - the accuracy has not improved for 2 seconds (and it is 300 m or better),
//        - 15 seconds have passed (best fix is used if it is 300 m or better, otherwise a clear error).
// ---------------------------------------------------------------------------
type LiveFix = { latitude: number; longitude: number; accuracy: number; address: string; final: boolean };

const reverseCache = new Map<string, string>();

// Coordinates -> readable address through OUR backend (the backend is also cached and races providers).
async function reverseAddress(latitude: number, longitude: number, timeoutMs = 6000): Promise<string> {
  const key = `${latitude.toFixed(5)},${longitude.toFixed(5)}`;
  const hit = reverseCache.get(key);
  if (hit) return hit;
  const response = await fetch(`${API_BASE}/api/geocode/reverse?lat=${latitude.toFixed(6)}&lon=${longitude.toFixed(6)}`, {
    credentials: 'include', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error('Address lookup failed');
  const data = await response.json();
  const label = featureLabel(data?.features?.[0]);
  if (!label) throw new Error('No readable address found');
  reverseCache.set(key, label);
  if (reverseCache.size > 100) reverseCache.delete(reverseCache.keys().next().value as string);
  return label;
}

function metersBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * 111320;
  const dLon = (bLon - aLon) * 111320 * Math.cos(((aLat + bLat) / 2) * Math.PI / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

// onUpdate is called while the location is still being refined (final = false), then once more with final = true.
// A fix with an empty address means "the pin moved, the address is still loading".
function resolveLiveLocation(onUpdate: (fix: LiveFix) => void): Promise<LiveFix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This browser does not support location access.')); return; }
    const GOOD_ENOUGH_M = 40;   // real GPS lock: stop immediately
    const ACCEPT_M = 300;       // worst accuracy we are willing to save
    const SHOW_M = 1500;        // do not even show a pin that is worse than this
    const SETTLE_MS = 2000;     // stop when accuracy has not improved for this long
    const MAX_MS = 15000;       // absolute limit

    let watchId: number | null = null;
    let best: GeolocationPosition | null = null;
    let settled = false;
    let lookupBusy = false;
    let lookupQueued = false;
    let latest: LiveFix | null = null; // last fix that already has an address
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let maxTimer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      clearTimeout(settleTimer);
      clearTimeout(maxTimer);
    };

    const tooCoarse = (accuracy: number) => new Error(
      `The best GPS reading is still ±${Math.round(accuracy)} metres. Move outdoors, enable precise location, and try again. You can also select your exact address from suggestions.`
    );

    const finish = async () => {
      if (settled) return;
      settled = true;
      stop();
      if (!best) { reject(new Error('GPS did not return a location. Enable device location services and browser permission, then try again.')); return; }
      const { latitude, longitude, accuracy } = best.coords;
      if (accuracy > ACCEPT_M) { reject(tooCoarse(accuracy)); return; }
      // Reuse the address we already have when it belongs to (almost) the same spot, so finishing costs no extra wait.
      let address = latest && metersBetween(latest.latitude, latest.longitude, latitude, longitude) < 30 ? latest.address : '';
      if (!address) { try { address = await reverseAddress(latitude, longitude); } catch { address = ''; } }
      const fix: LiveFix = { latitude, longitude, accuracy, address, final: true };
      onUpdate(fix);
      resolve(fix);
    };

    // Address lookups run one at a time; if a better fix arrives meanwhile, the newest one is looked up next.
    const lookup = async (position: GeolocationPosition) => {
      if (lookupBusy) { lookupQueued = true; return; }
      lookupBusy = true;
      const { latitude, longitude, accuracy } = position.coords;
      try {
        const address = await reverseAddress(latitude, longitude);
        if (!settled) { latest = { latitude, longitude, accuracy, address, final: false }; onUpdate(latest); }
      } catch { /* the final step falls back to the coordinates */ }
      finally {
        lookupBusy = false;
        if (lookupQueued && !settled && best) { lookupQueued = false; void lookup(best); }
      }
    };

    maxTimer = setTimeout(() => { void finish(); }, MAX_MS);

    try {
      watchId = navigator.geolocation.watchPosition(position => {
        if (settled) return;
        const { latitude, longitude, accuracy } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy <= 0) return;
        if (best && accuracy >= best.coords.accuracy) return; // not better: ignore
        const improvedALot = !best || accuracy < best.coords.accuracy * 0.75;
        best = position;
        if (accuracy <= SHOW_M && improvedALot) {
          onUpdate({ latitude, longitude, accuracy, address: '', final: false }); // move the pin right now
          void lookup(position);                                                   // and fetch its address right now
        }
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => { if (best && best.coords.accuracy <= ACCEPT_M) void finish(); }, SETTLE_MS);
        if (accuracy <= GOOD_ENOUGH_M) void finish();
      }, error => {
        if (settled) return;
        if (error.code === 1) {
          settled = true; stop();
          reject(new Error('Location permission denied. Allow precise location access for this site in Chrome settings.'));
          return;
        }
        if (best && best.coords.accuracy <= ACCEPT_M) { void finish(); return; }
        settled = true; stop();
        reject(new Error(error.code === 2
          ? 'Your device could not determine its location. Turn on Windows/device Location Services and try outdoors.'
          : 'GPS timed out. Keep this page open, enable device location services, and try again.'));
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: MAX_MS });
    } catch {
      settled = true; stop();
      reject(new Error('Could not start GPS. Check browser location permissions.'));
    }
  });
}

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

// ---------------------------------------------------------------------------
// Address search. Every address field in this dashboard talks to OUR backend (/api/geocode/*), which
// caches results, falls back between free providers and ranks nearby places first. The browser never
// calls a map provider directly anymore (that was slow and often blocked).
// ---------------------------------------------------------------------------
const addressSearchCache = new Map<string, any[]>();

function featureLabel(f: any): string {
  const p = f?.properties || {};
  if (p.label) return String(p.label);
  return [p.name, p.street, p.suburb || p.district, p.city || p.town || p.village, p.state, p.postcode, p.country]
    .filter((v, i, a) => v && a.indexOf(v) === i).join(', ');
}

async function searchAddresses(query: string, bias: LatLng | null, signal: AbortSignal): Promise<any[]> {
  const q = query.trim().replace(/\s+/g, ' ');
  const biasQuery = bias ? `&lat=${bias.latitude.toFixed(4)}&lon=${bias.longitude.toFixed(4)}` : '';
  // The cache key rounds the bias (about 11 km) so nearby searches share results.
  const key = `${q.toLowerCase()}|${bias ? `${bias.latitude.toFixed(1)},${bias.longitude.toFixed(1)}` : '-'}`;
  const hit = addressSearchCache.get(key);
  if (hit) return hit;
  const response = await fetch(`${API_BASE}/api/geocode/search?q=${encodeURIComponent(q)}${biasQuery}`, {
    credentials: 'include', headers: { Accept: 'application/json' }, signal,
  });
  if (!response.ok) throw new Error('Address search unavailable');
  const data = await response.json();
  const results = (Array.isArray(data?.features) ? data.features : []).filter((f: any) =>
    Array.isArray(f?.geometry?.coordinates) &&
    Number.isFinite(Number(f.geometry.coordinates[0])) && Number.isFinite(Number(f.geometry.coordinates[1])));
  if (results.length) {
    addressSearchCache.set(key, results);
    if (addressSearchCache.size > 200) addressSearchCache.delete(addressSearchCache.keys().next().value as string);
  }
  return results;
}

// A text field with live address suggestions (like Google Maps): 250 ms debounce, old requests are
// cancelled, results are cached, arrow keys + Enter + Esc work, and the dropdown closes on selection.
// Suggestions are searched only while the user is typing (not when the address is filled in by code,
// for example by the live-location button), which saves useless requests.
function AddressAutocomplete({ value, onChange, onSelect, bias, placeholder, required, minLength = 5, maxLength = 300, hint }: {
  value: string;
  onChange: (value: string) => void;
  onSelect: (hit: AddressHit) => void;
  bias?: LatLng | null;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  hint?: React.ReactNode;
}) {
  const [items, setItems] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(-1);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipValueRef = useRef<string | null>(null); // the address we just filled in: do not search for it again
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const biasRef = useRef<LatLng | null>(bias || null);
  biasRef.current = bias || null;
  const openRef = useRef(false);
  openRef.current = open;

  useEffect(() => {
    if (skipValueRef.current !== null) {
      const same = value === skipValueRef.current;
      skipValueRef.current = null;
      if (same) return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    const q = value.trim();
    // Address changed by code (live location, edit form opening...): no search needed.
    if (!openRef.current || q.length < 3) {
      abortRef.current?.abort();
      setItems([]); setLoading(false); setFailed(false); setActive(-1);
      return;
    }
    setLoading(true);
    timerRef.current = setTimeout(async () => {
      abortRef.current?.abort(); // a newer search replaces the older one
      const controller = new AbortController();
      abortRef.current = controller;
      let timedOut = false;
      const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 6000);
      try {
        const results = await searchAddresses(q, biasRef.current, controller.signal);
        if (controller.signal.aborted) return;
        setItems(results); setFailed(false); setActive(-1);
      } catch {
        if (!controller.signal.aborted || timedOut) { setItems([]); setFailed(true); }
      } finally {
        window.clearTimeout(timeout);
        if (abortRef.current === controller) { abortRef.current = null; setLoading(false); }
      }
    }, 250);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [value]);

  useEffect(() => () => {
    abortRef.current?.abort();
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  // Close the dropdown when the user clicks somewhere else.
  useEffect(() => {
    const onDown = (event: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  function choose(feature: any) {
    const [longitude, latitude] = feature.geometry.coordinates.map(Number);
    const address = (featureLabel(feature) || value).slice(0, maxLength);
    skipValueRef.current = address;
    abortRef.current?.abort();
    setOpen(false); setItems([]); setActive(-1); setLoading(false); setFailed(false);
    onSelect({ address, latitude, longitude });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { setOpen(false); return; }
    if (!open || items.length === 0) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => (i + 1) % items.length); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (i <= 0 ? items.length - 1 : i - 1)); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(items[active >= 0 ? active : 0]); }
  }

  const showBox = open && value.trim().length >= 3;
  return <div ref={wrapRef} className="relative z-20">
    <input
      value={value}
      onChange={e => { onChange(e.target.value); setOpen(true); }}
      onFocus={() => setOpen(true)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      required={required}
      minLength={minLength}
      maxLength={maxLength}
      autoComplete="off"
      role="combobox"
      aria-expanded={showBox}
      aria-autocomplete="list"
      className="field"
    />
    {showBox && <div role="listbox" className="absolute left-0 right-0 top-full z-[2000] mt-1 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-2xl">
      {items.map((f, i) => {
        const label = featureLabel(f);
        const title = String(f.properties?.name || label.split(',')[0] || 'Selected location');
        const rest = label.startsWith(title) ? label.slice(title.length).replace(/^,\s*/, '') : label;
        return <button type="button" role="option" aria-selected={i === active} key={`${f.geometry.coordinates.join(',')}:${i}`}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(f)} onMouseEnter={() => setActive(i)}
          className={`flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left ${i === active ? 'bg-orange-50' : 'hover:bg-orange-50'}`}>
          <MapPin size={15} className="mt-0.5 shrink-0 text-[#F26B1D]" />
          <span className="min-w-0 flex-1"><b className="block truncate text-[13px]">{title}</b>{rest && <span className="block truncate text-[11px] text-[#5B6779]">{rest}</span>}</span>
        </button>;
      })}
      {loading && items.length === 0 && <p className="px-3 py-2.5 text-xs text-slate-500">Searching addresses…</p>}
      {loading && items.length > 0 && <p className="px-3 py-1 text-[10px] text-slate-400">Updating suggestions…</p>}
      {!loading && failed && <p className="px-3 py-2.5 text-xs text-amber-700">Address search is busy right now. Keep typing, or place the pin on the map.</p>}
      {!loading && !failed && items.length === 0 && <p className="px-3 py-2.5 text-xs text-slate-500">No match yet. Add your area, city and PIN code.</p>}
    </div>}
    {hint}
  </div>;
}

function PickupLocationPicker({ address, onAddressChange, point, onPointChange }: {
  address: string;
  onAddressChange: (value: string) => void;
  point: { latitude: number; longitude: number } | null;
  onPointChange: (value: { latitude: number; longitude: number } | null) => void;
}) {
  const [locating, setLocating] = useState(false);
  const [mapError, setMapError] = useState('');
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  // The map preview follows the exact coordinates selected from autocomplete or GPS.
  // Google Maps Embed provides the same familiar map appearance as the supplied reference image.
  const mapQuery = point
    ? `${point.latitude},${point.longitude}`
    : address.trim() || 'India';
  const mapZoom = point ? 16 : address.trim() ? 14 : 5;
  const mapSrc = `https://maps.google.com/maps?q=${encodeURIComponent(mapQuery)}&z=${mapZoom}&output=embed`;

  function handleSelect(hit: AddressHit) {
    setMapError('');
    onAddressChange(hit.address);
    onPointChange({ latitude: hit.latitude, longitude: hit.longitude });
    setGpsAccuracy(null);
  }

  async function useLiveLocation() {
    if (locating) return;
    if (!navigator.geolocation) { setMapError('This browser does not support location access.'); return; }
    setLocating(true); setMapError('');
    try {
      // The pin and the address are filled in as soon as the first fix arrives, then refined if a better fix comes.
      await resolveLiveLocation(fix => {
        onPointChange({ latitude: fix.latitude, longitude: fix.longitude });
        setGpsAccuracy(fix.accuracy);
        if (fix.address) onAddressChange(fix.address);
        else if (fix.final) onAddressChange(`${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}`);
      });
    } catch (error) {
      setMapError(error instanceof Error ? error.message : 'Could not detect an accurate GPS location.');
    } finally {
      setLocating(false);
    }
  }

  return <div className="relative z-10 space-y-3">
    <div>
      <label className="mb-1.5 block text-xs font-semibold">Pickup address</label>
      <AddressAutocomplete
        value={address}
        onChange={v => { onAddressChange(v); onPointChange(null); }}
        onSelect={handleSelect}
        bias={point}
        placeholder="Start typing: area, street, landmark, city or PIN code"
        hint={<p className="mt-1 text-[10px] text-[#5B6779]">Select an address from the suggestions or use your current GPS location. The map preview updates to the selected location.</p>}
      />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={useLiveLocation} disabled={locating} className="inline-flex items-center gap-2 rounded-lg bg-[#F26B1D] px-3 py-2 text-xs font-bold text-white disabled:opacity-60"><MapPin size={14}/>{locating ? 'Detecting location…' : 'Use live location'}</button>
      {locating && gpsAccuracy !== null && <span className="text-[11px] text-[#5B6779]">Found you (±{Math.round(gpsAccuracy)} m), improving accuracy…</span>}
    </div>
    <div className="relative z-0 isolate h-72 w-full overflow-hidden rounded-xl border border-[#D9DFE7] bg-[#E8EEF2]" aria-label="Selected pickup location map">
      <iframe
        key={mapSrc}
        title="Donor pickup location map"
        src={mapSrc}
        width="100%"
        height="100%"
        style={{ border: 0, display: 'block' }}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        allowFullScreen
      />
    </div>
    {point && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">Selected coordinates: {point.latitude.toFixed(6)}, {point.longitude.toFixed(6)}{gpsAccuracy !== null ? ` · GPS reported accuracy ±${Math.round(gpsAccuracy)} m` : ' · Address selected from map search'}</p>}
    {mapError && <p className="text-xs text-red-600">{mapError}</p>}
  </div>;
}

// Finds coordinates for a typed address through OUR backend (cached, with provider fallback).
// If the full address finds nothing, the most specific part (house/flat number) is dropped and it tries again.
async function geocodeAddress(address: string): Promise<{ latitude: number; longitude: number }> {
  const cleanAddress = address.trim().replace(/\s+/g, ' ');
  if (cleanAddress.length < 5) {
    throw new Error('Enter a complete pickup address with area/locality, city and PIN code.');
  }
  if (/^(india|karnataka|uttarakhand|bihar|delhi|maharashtra|uttar pradesh)$/i.test(cleanAddress)) {
    throw new Error('Address is too broad. Enter your street/area, city, state and PIN code.');
  }

  const parts = cleanAddress.split(',').map(p => p.trim()).filter(Boolean);
  let features: any[] = [];
  try {
    for (let i = 0; i < Math.min(parts.length, 3); i++) {
      const query = parts.slice(i).join(', ');
      if (query.length < 3) break;
      features = await searchAddresses(query, null, AbortSignal.timeout(12000));
      if (features.length) break;
    }
  } catch {
    throw new Error('Address map lookup failed. Check your internet connection and try again.');
  }

  const first = features[0];
  if (!first) throw new Error('Address not found. Enter the complete pickup area, city, state and PIN code.');
  const [longitude, latitude] = first.geometry.coordinates.map(Number);
  return { latitude, longitude };
}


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

// The donor-facing label of a donation status. A pickup confirmed by the NGO shows as "Pickup scheduled",
// and a pickup the NGO marked as received shows as "Completed".
const isDonationCompleted = (d: any) => d?.status === 'Completed' || Boolean(d?.schedule?.receivedAt);
const statusKey = (d: any): string => isDonationCompleted(d) ? 'Completed' : d?.status || 'Pending';
const statusLabel = (d: any): string => {
  if (isDonationCompleted(d)) return 'Completed';
  if (d?.status === 'Scheduled' || d?.schedule?.status === 'Confirmed') return 'Pickup scheduled';
  return d?.status || 'Pending';
};
const statusColor = (d: any): string => {
  const k = statusLabel(d) === 'Pickup scheduled' ? 'Scheduled' : statusKey(d);
  return STATUS_COLORS[k] || '#94A3B8';
};

/*
  NOTE: the Google Fonts @import was removed from this CSS string because it blocks rendering.
  Put this in the <head> of index.html (IBM Plex Mono is new, used by the industrial intake console):

  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=IBM+Plex+Mono:wght@500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet">
*/
const CSS = `
.dd{box-sizing:border-box;width:100%;min-width:0;--ink:#0E1726;--ink2:#16233A;--canvas:#EDF0F4;--line:#D9DFE7;--muted:#5B6779;--orange:#F26B1D;--teal:#0F9D8A;--blue:#2F5BEA;
font-family:'IBM Plex Sans',system-ui,sans-serif;background:var(--canvas);color:var(--ink)}
.dd *{box-sizing:border-box}
.dd main{width:0;min-width:0;flex:1 1 auto}
.dd main>div{width:100%;max-width:none}
@media(max-width:640px){.dd main>div{padding:12px}.dd .panel{border-radius:9px}}
.dd .dh{font-family:'Barlow',sans-serif;letter-spacing:-.01em}
.dd .mono{font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace}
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
@keyframes beltmove{from{background-position:0 0}to{background-position:48px 0}}
@keyframes flash{0%{box-shadow:0 0 0 0 rgba(242,107,29,.85)}60%{box-shadow:0 0 0 10px rgba(242,107,29,.25)}100%{box-shadow:0 0 0 0 rgba(242,107,29,0)}}
.dd .line-anim{stroke-dasharray:var(--len);animation:draw 1.4s ease-out both}
.dd .bar-anim{transform-origin:bottom;animation:rise .8s ease-out both}
.dd .scan{position:absolute;inset:0 auto 0 0;width:35%;background:linear-gradient(90deg,transparent,rgba(242,107,29,.25),transparent);animation:sweep 2.6s linear infinite}
.dd tbody tr:hover{background:#F6F8FB}

/* ---- Industrial donation intake console ---- */
.dd .hazard{background:repeating-linear-gradient(-45deg,#F26B1D 0 12px,#0E1726 12px 24px)}
.dd .hazard.moving{animation:beltmove 1.4s linear infinite}
.dd .ind{position:relative;background:#fff;border:2px solid var(--ink);border-radius:4px;overflow:visible}
.dd .ind.flash{animation:flash 1.4s ease-out}
.dd .ind-head{display:flex;align-items:center;justify-content:space-between;gap:.75rem;background:var(--ink);color:#fff;padding:.65rem 1rem;border-bottom:2px solid var(--orange)}
.dd .ind-tag{font-size:.68rem;letter-spacing:.16em;color:#F9A66E}
.dd .led{display:inline-block;width:.6rem;height:.6rem;border-radius:9999px;background:#475569;border:1px solid rgba(255,255,255,.35)}
.dd .led.on{background:#22C55E;box-shadow:0 0 9px #22C55E}
.dd .led.busy{background:#F59E0B;box-shadow:0 0 9px #F59E0B}
.dd .ind .field{border:1.5px solid #9AA5B5;border-radius:3px;background:#FBFCFD}
.dd .ind .field:focus{border-color:var(--orange);box-shadow:0 0 0 3px rgba(242,107,29,.18);background:#fff}
.dd .mode-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.35rem;padding:.8rem .25rem;border:2px solid var(--ink);border-radius:3px;background:#fff;color:var(--ink);font-size:.72rem;font-weight:700;transition:transform .12s,background .12s,box-shadow .12s}
.dd .mode-btn:hover{background:#FFF4EC}
.dd .mode-btn.on{background:var(--orange);color:#fff;box-shadow:inset 0 -4px 0 rgba(14,23,38,.35)}
.dd .seg{flex:1;height:.55rem;background:#334155;border-radius:1px}
.dd .seg.on{background:var(--orange)}
.dd .plate{border:1.5px dashed #9AA5B5;border-radius:3px;background:#F6F8FB}
.dd .submit-bar{position:relative;display:flex;align-items:center;justify-content:center;gap:.6rem;width:100%;padding:1rem 1.25rem;background:var(--ink);color:#fff;font-weight:700;font-size:.9rem;border-radius:3px;border:2px solid var(--ink);box-shadow:inset 0 -5px 0 var(--orange);transition:background .15s,transform .15s}
.dd .submit-bar:hover:not(:disabled){background:#16233A;transform:translateY(-1px)}
.dd .submit-bar:disabled{opacity:.55}
@media(prefers-reduced-motion:reduce){.dd *{animation:none!important;transition:none!important}}
`;

// The clock lives in its own tiny component, so ticking every second re-renders only this text,
// not the whole dashboard.
// NOTE: named "LiveClock" (not "Clock") because "Clock" is already the lucide-react icon imported above.
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return <>{now.toLocaleTimeString('en-IN')}</>;
}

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
  const [editPoint, setEditPoint] = useState<LatLng | null>(null);
  // ---- view details (id only, so the window always shows the latest data after a refresh) ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const [condition, setCondition] = useState('Good');
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupPoint, setPickupPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [pickupDate, setPickupDate] = useState('');
  const [donations, setDonations] = useState<any[]>([]);
  const [profileName, setProfileName] = useState('');
  const [ngoRequests, setNgoRequests] = useState<any[]>([]);
  const [ngoLoading, setNgoLoading] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<any | null>(null);
  const [requestDonateQuantity, setRequestDonateQuantity] = useState('1');
  const [requestPickupAddress, setRequestPickupAddress] = useState('');
  const [requestPickupPoint, setRequestPickupPoint] = useState<LatLng | null>(null);
  const [requestPickupDate, setRequestPickupDate] = useState('');
  const [requestSearch, setRequestSearch] = useState('');
  const [requestCategory, setRequestCategory] = useState('All');
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [scanPreview, setScanPreview] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<any | null>(null);
  const [scanMode, setScanMode] = useState<InputMode>('manual');
  const [aiFilled, setAiFilled] = useState(false);
  const [manifestFlash, setManifestFlash] = useState(false); // highlights the manifest after "Re-apply"
  const [reapplyMsg, setReapplyMsg] = useState('');           // small inline confirmation next to the button
  const [cameraActive, setCameraActive] = useState(false);
  const [speechActive, setSpeechActive] = useState(false);
  const [speechTranscript, setSpeechTranscript] = useState('');
  const [speechBusy, setSpeechBusy] = useState(false);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const manifestRef = useRef<HTMLDivElement | null>(null);

  // ---- Matches panel state ----
  const [matchSearch, setMatchSearch] = useState('');
  const [matchFilter, setMatchFilter] = useState<'All' | 'To schedule' | 'Scheduled'>('All');
  const [scheduleTarget, setScheduleTarget] = useState<any | null>(null);
  const [schedAddress, setSchedAddress] = useState('');
  const [schedPoint, setSchedPoint] = useState<LatLng | null>(null);
  const [schedLocating, setSchedLocating] = useState(false);
  const [schedLocationError, setSchedLocationError] = useState('');
  const [schedDate, setSchedDate] = useState('');
  const [schedTime, setSchedTime] = useState('10:00');
  const [schedNote, setSchedNote] = useState('');
  const [schedules, setSchedules] = useState<Record<string, any>>({});

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include', signal: AbortSignal.timeout(8000) });
        if (!response.ok) {
          // 503 = the server is running but cannot reach its database for a moment (not a sign-in problem).
          if (response.status === 503) {
            const info = await response.json().catch(() => ({}));
            throw new Error(info.message || 'The server cannot reach the database right now. Please wait a moment and refresh the page.');
          }
          throw new Error('Your session is missing or has expired. Please sign in again.');
        }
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

  const matchCount = matches.length;
  const unscheduledCount = matches.filter(m => !m.schedule || m.schedule.status === 'Rejected').length;

  const visibleMatches = useMemo(() => matches.filter(m => {
    const text = `${m.donation.itemName} ${m.request.ngoName || ''} ${m.request.location || ''}`.toLowerCase();
    const needs = !m.schedule || m.schedule.status === 'Rejected';
    const okFilter = matchFilter === 'All' || (matchFilter === 'Scheduled' ? !needs : needs);
    return okFilter && text.includes(matchSearch.trim().toLowerCase());
  }), [matches, matchSearch, matchFilter]);

  const nav: { label: Section; icon: React.ElementType; badge?: number; tag?: string }[] = [
    { label: 'Overview', icon: LayoutDashboard },
    { label: 'Donate Items', icon: PackagePlus, tag: 'AI' },
    { label: 'My Donations', icon: History },
    { label: 'NGO Requests', icon: HeartHandshake }, { label: 'Matches', icon: GitMerge, badge: matchCount },
    { label: 'Profile & Settings', icon: UserRound },
  ];

  const visibleDonations = useMemo(() => donations.filter(d => `${d.itemName} ${d.type} ${d.status} ${statusLabel(d)}`.toLowerCase().includes(search.toLowerCase())), [donations, search]);

  // The donation shown in the View details window (always the latest copy from the API).
  const detailDonation = useMemo(() => detailId ? donations.find(d => String(d.id) === String(detailId)) || null : null, [donations, detailId]);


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
      const sk = statusKey(d);
      status[sk] = (status[sk] || 0) + 1;
    });
    return { months, cats, status };
  }, [donations]);

  const pending = donations.filter(d => d.status === 'Pending').length;
  const completed = donations.filter(d => isDonationCompleted(d)).length;
  const spark = analytics.months.map(m => m.count);

  useEffect(() => { if (user && section === 'NGO Requests') void loadNgoRequests(); }, [user, section]);

  // Leaving the Donate page must switch the camera and microphone off.
  useEffect(() => {
    if (section !== 'Donate Items') { stopCamera(); stopSpeechRecognition(); }
  }, [section]);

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
      const requestPickupCoordinates = requestPickupPoint || await geocodeAddress(requestPickupAddress.trim());
      const response = await fetch(`${API_BASE}/api/donor/ngo-requests/${encodeURIComponent(selectedRequest.id)}/donate`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity: qty, unit: getUnit(selectedRequest), pickupAddress: requestPickupAddress.trim(), pickupLatitude: requestPickupCoordinates.latitude, pickupLongitude: requestPickupCoordinates.longitude, pickupDate: requestPickupDate }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Could not submit this donation.');
      const needDonationId = data.donation?.id ?? data.id ?? data.donationId;
      if (needDonationId != null) saveUnit(`d:${needDonationId}`, getUnit(selectedRequest));
      setSelectedRequest(null); setRequestDonateQuantity('1'); setRequestPickupAddress(''); setRequestPickupPoint(null); setRequestPickupDate('');
      await Promise.all([loadNgoRequests(), fetchDonations(true)]);
      setNotice({ type: 'success', text: data.message || 'Donation pledged successfully. It is awaiting review.' });
    } catch (e) { setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Donation could not be submitted.' }); }
    finally { setBusy(false); }
  }

  // ---- schedule a pickup for a match; the request is sent to the NGO ----
  function openSchedule(m: any) {
    setScheduleTarget(m);
    setSchedAddress(m.schedule?.pickupAddress || m.donation.pickupAddress || '');
    const savedLat = m.schedule?.pickupLatitude ?? m.donation.pickupLatitude;
    const savedLon = m.schedule?.pickupLongitude ?? m.donation.pickupLongitude;
    setSchedPoint(Number.isFinite(Number(savedLat)) && Number.isFinite(Number(savedLon))
      ? { latitude: Number(savedLat), longitude: Number(savedLon) } : null);
    setSchedLocationError('');
    setSchedDate(m.schedule?.pickupDate || (m.donation.pickupDate ? String(m.donation.pickupDate).slice(0, 10) : ''));
    setSchedTime(m.schedule?.pickupTime || '10:00');
    setSchedNote(m.schedule?.note || '');
  }

  // Same fast live-location flow as the Donate page: pin + address appear after the first fix, then get refined.
  async function useScheduleLiveLocation() {
    if (schedLocating) return;
    setSchedLocating(true);
    setSchedLocationError('');
    try {
      const fix = await resolveLiveLocation(update => {
        setSchedPoint({ latitude: update.latitude, longitude: update.longitude });
        if (update.address) setSchedAddress(update.address);
      });
      if (!fix.address) {
        setSchedAddress(`${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}`);
        setSchedLocationError('GPS coordinates were detected, but no readable address was found. Please select an address from the dropdown.');
      } else {
        setSchedLocationError(`Precise GPS selected (±${Math.round(fix.accuracy)} m).`);
      }
    } catch (error) {
      setSchedLocationError(error instanceof Error ? error.message : 'Could not detect an accurate GPS location.');
    } finally {
      setSchedLocating(false);
    }
  }

  async function submitSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!scheduleTarget) return;
    if (schedAddress.trim().length < 5) { setNotice({ type: 'error', text: 'Enter a pickup location of at least 5 characters (street, city, pincode).' }); return; }
    if (!schedPoint) { setNotice({ type: 'error', text: 'Select an address from the dropdown or use Live Location so the exact pickup point can be saved.' }); return; }
    if (!schedDate || !schedTime) { setNotice({ type: 'error', text: 'Choose a pickup date and time.' }); return; }
    const payload = {
      donationId: scheduleTarget.donation.id, requestId: scheduleTarget.request.id,
      pickupAddress: schedAddress.trim(),
      pickupLatitude: schedPoint?.latitude ?? null,
      pickupLongitude: schedPoint?.longitude ?? null,
      pickupDate: schedDate, pickupTime: schedTime, note: schedNote.trim(),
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

  // Fill the manifest (the donation form on the same page) from an AI result.
  function applyScanResultToDonation(result: any) {
    const known = ITEM_TO_CATEGORY[result.itemName];
    if (known) { setItemName(result.itemName); setCustomItem(''); }
    else { setItemName('Others'); setCustomItem(result.customName || result.itemName || ''); }
    if (['New', 'Like new', 'Good', 'Fair'].includes(result.condition)) setCondition(result.condition);
    setQuantity(String(Math.max(1, Math.min(10000, Math.round(Number(result.quantity) || 1)))));
    setUnit(result.unit && UNITS.includes(result.unit) ? result.unit : unitFor(result.itemName));
    if (result.pickupAddress) { setPickupAddress(String(result.pickupAddress).slice(0, 300)); setPickupPoint(null); }
    if (result.pickupDate) setPickupDate(result.pickupDate);
  }

  // "Re-apply to manifest" button.
  // It copies the AI reading (item, quantity, unit, condition...) back into the manifest form,
  // which is useful after you changed the form by hand and want the AI values back.
  // It now ALWAYS gives visible feedback: scrolls to the manifest, flashes it, and shows a message.
  function reapplyScanToManifest() {
    if (!scanResult) return;
    applyScanResultToDonation(scanResult);
    setAiFilled(true);
    setNotice(null);
    setManifestFlash(false);
    window.setTimeout(() => {
      setManifestFlash(true);
      manifestRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
    setReapplyMsg('Applied to manifest ✓ (see Station 02)');
    window.setTimeout(() => setManifestFlash(false), 1700);
    window.setTimeout(() => setReapplyMsg(''), 4000);
  }

  // Every AI method (photo, live camera, voice) ends here: fill the form on this same page.
  function handleScanOutcome(result: any, source: 'photo' | 'camera' | 'voice') {
    if (!result || result.valid === false || result.itemName === 'Others' || Number(result.confidence ?? 0) < 0.58) {
      setScanResult(null);
      setAiFilled(false);
      setNotice({
        type: 'error',
        text: source === 'voice'
          ? 'I could not identify a supported donated item from your voice. Please clearly say the item name and quantity, then try again.'
          : 'No supported donated item was identified. Please upload/capture a clear image of the donated item (clothing, food, books, electronics or listed supplies).',
      });
      return;
    }
    setScanResult(result);
    applyScanResultToDonation(result);
    setAiFilled(true);
    setNotice({
      type: 'success',
      text: source === 'voice'
        ? `Voice details recognized: ${result.itemName}, quantity ${result.quantity} ${result.unit || unitFor(result.itemName)}. Please review the manifest and complete pickup details.`
        : `${source === 'camera' ? 'Live capture' : 'Uploaded image'} recognized: ${result.itemName}, quantity ${result.quantity} ${result.unit || unitFor(result.itemName)}. Please verify the count and complete pickup details.`,
    });
    window.setTimeout(() => { if (window.innerWidth < 1280) manifestRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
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
      handleScanOutcome(d.result, 'photo');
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
      handleScanOutcome(data.result, 'camera');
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
      setScanPreview(null);
      handleScanOutcome(data.result, 'voice');
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not process speech.' });
    } finally { setSpeechBusy(false); }
  }

  function changeMode(mode: InputMode) {
    setScanMode(mode);
    if (mode !== 'camera') stopCamera();
    if (mode !== 'speech') stopSpeechRecognition();
  }

  useEffect(() => () => {
    cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    try { speechRecognitionRef.current?.stop(); } catch { /* cleanup */ }
  }, []);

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
    // Keep the saved coordinates until the donor changes the address text.
    setEditPoint(d.pickupLatitude != null && d.pickupLongitude != null && Number.isFinite(Number(d.pickupLatitude)) && Number.isFinite(Number(d.pickupLongitude))
      ? { latitude: Number(d.pickupLatitude), longitude: Number(d.pickupLongitude) } : null);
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
      const pickupCoordinates = editPoint || await geocodeAddress(editForm.pickupAddress.trim());
      const response = await fetch(`${API_BASE}/api/donations/${encodeURIComponent(editTarget.id)}`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: finalName, category: isOther ? 'Other' : ITEM_TO_CATEGORY[editForm.itemName], quantity: qtyNum, unit: editForm.unit,
          condition: editForm.condition, pickupAddress: editForm.pickupAddress.trim(), pickupLatitude: pickupCoordinates.latitude, pickupLongitude: pickupCoordinates.longitude, pickupDate: editForm.pickupDate,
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
      const pickupCoordinates = pickupPoint || await geocodeAddress(pickupAddress.trim());
      const response = await fetch(`${API_BASE}/api/donations`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemName: finalName, category: isOther ? 'Other' : ITEM_TO_CATEGORY[itemName], quantity: Number(quantity), unit, condition, pickupAddress: pickupAddress.trim(), pickupLatitude: pickupCoordinates.latitude, pickupLongitude: pickupCoordinates.longitude, pickupDate }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const details = data.errors ? Object.entries(data.errors).map(([f, m]) => `${f}: ${(m as string[]).join(', ')}`).join(' | ') : '';
        throw new Error(`${data.message || 'Donation could not be saved.'}${details ? ' (' + details + ')' : ''}`);
      }
      const newDonationId = data.donation?.id ?? data.id ?? data.donationId;
      if (newDonationId != null) saveUnit(`d:${newDonationId}`, unit);
      await fetchDonations(true);
      setItemName(''); setCustomItem(''); setQuantity('1'); setUnit('pcs'); setCondition('Good'); setPickupAddress(''); setPickupPoint(null); setPickupDate('');
      setScanResult(null); setScanPreview(null); setAiFilled(false); setSpeechTranscript(''); setScanMode('manual'); setReapplyMsg('');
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
  const fmtDateTime = (v?: string) => { if (!v) return '—'; const d = new Date(v); return isNaN(+d) ? '—' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };

  // ---- donation manifest readiness (4 required checks) ----
  const manifestChecks = [
    { label: 'Item', ok: itemName === 'Others' ? customItem.trim().length > 0 : itemName !== '' },
    { label: 'Quantity', ok: Number.isInteger(Number(quantity)) && Number(quantity) >= 1 && Number(quantity) <= 10000 },
    { label: 'Address', ok: pickupAddress.trim().length >= 5 },
    { label: 'Date', ok: pickupDate !== '' },
  ];
  const readyCount = manifestChecks.filter(c => c.ok).length;
  const stationLed = scanBusy || speechBusy ? 'busy' : cameraActive || speechActive ? 'on' : '';
  const MODES: { id: InputMode; label: string; icon: React.ElementType }[] = [
    { id: 'manual', label: 'Manual', icon: PenLine },
    { id: 'upload', label: 'Photo', icon: ImagePlus },
    { id: 'camera', label: 'Camera', icon: Video },
    { id: 'speech', label: 'Voice', icon: Mic },
  ];

  return <div className="dd h-screen min-h-0 overflow-hidden">
    <style>{CSS}</style>
    <div className="flex h-screen min-h-0 overflow-hidden">
      {mobileMenu && <button aria-label="Close menu" onClick={() => setMobileMenu(false)} className="fixed inset-0 z-30 bg-black/50 lg:hidden" />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col bg-[#0E1726] text-slate-300 transition-transform lg:static lg:translate-x-0 ${mobileMenu ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-[72px] items-center justify-between border-b border-white/10 px-5">
          <button onClick={() => setSection('Overview')} className="flex items-center gap-3 text-left"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#F26B1D] text-white"><Boxes size={19} /></span><span><b className="dh block text-[16px] leading-none text-white">AI-Bridge</b><small className="text-[11px] text-slate-400">Donor workspace</small></span></button>
          <button onClick={() => setMobileMenu(false)} className="lg:hidden"><X size={19} /></button>
        </div>
        <nav className="flex-1 space-y-1 px-3 py-5">{nav.map(n => { const on = section === n.label; return <button key={n.label} onClick={() => { setSection(n.label); setMobileMenu(false); setNotice(null); }} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium transition ${on ? 'bg-white/10 text-white shadow-[inset_3px_0_0_#F26B1D]' : 'hover:bg-white/5 hover:text-white'}`}><n.icon size={17} /><span className="flex-1">{n.label}</span>{n.tag && <span className="mono inline-flex items-center gap-1 rounded-sm border border-[#F26B1D]/60 px-1.5 py-0.5 text-[9px] font-semibold leading-none tracking-wider text-[#F9A66E]"><Sparkles size={9} />{n.tag}</span>}{!!n.badge && <span className="rounded-full bg-[#F26B1D] px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums">{n.badge}</span>}{on && <ChevronRight size={14} />}</button>; })}</nav>
        <div className="border-t border-white/10 p-4">
          <div className="mb-3 rounded-lg bg-white/5 p-3"><div className="flex items-center gap-2 text-xs text-white"><span className="live relative h-2 w-2 rounded-full bg-[#22C55E]" />System online</div><p className="mt-1 text-[11px] text-slate-400">{lastSync ? `Synced ${lastSync.toLocaleTimeString('en-IN')}` : 'Syncing…'}</p></div>
          <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition hover:bg-red-500/10 hover:text-red-300"><LogOut size={17} /> Sign out</button>
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-[#D9DFE7] bg-white/90 px-4 backdrop-blur sm:px-7">
          <div className="flex items-center gap-3"><button onClick={() => setMobileMenu(true)} className="rounded-lg p-2 hover:bg-slate-100 lg:hidden"><Menu size={20} /></button><div><p className="text-[11px] text-[#5B6779]">Donor portal</p><h1 className="dh text-xl font-bold">{section}</h1></div></div>
          <div className="flex items-center gap-3">
            <span className="hidden text-right text-[11px] leading-4 text-[#5B6779] md:block"><b className="dh block text-sm tabular-nums text-[#0E1726]"><LiveClock /></b>{new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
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
                        <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full ${item.status === 'confirmed' || item.status === 'completed' ? 'bg-emerald-50 text-emerald-700' : item.status === 'rejected' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>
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
                <div className="mt-4 space-y-4">{stages.map(s => { const n = analytics.status[s] || 0; return <div key={s}><div className="mb-1 flex justify-between text-xs"><span className="font-medium">{s === 'Scheduled' ? 'Pickup scheduled' : s}</span><b className="tabular-nums">{n}</b></div><div className="h-2 overflow-hidden rounded-full bg-[#EDF0F4]"><div className="h-full rounded-full transition-all duration-1000" style={{ width: `${(n / total) * 100}%`, background: STATUS_COLORS[s] }} /></div></div>; })}</div>
              </section>

              <section className="panel p-5">
                <div className="flex items-center justify-between"><div><h3 className="dh text-lg font-bold">Recent donations</h3><p className="text-xs text-[#5B6779]">Latest activity</p></div><button onClick={() => setSection('My Donations')} className="text-xs font-semibold text-[#F26B1D]">View all <ArrowUpRight size={13} className="inline" /></button></div>
                {donations.length === 0 ? <div className="my-6 rounded-lg border border-dashed border-[#D9DFE7] p-8 text-center"><PackagePlus size={24} className="mx-auto text-[#F26B1D]" /><p className="mt-3 text-sm font-semibold">No donations yet</p><button onClick={() => setSection('Donate Items')} className="mt-2 text-xs font-bold text-[#F26B1D]">Make your first donation</button></div>
                  : <div className="mt-4 space-y-2.5">{donations.slice(0, 4).map((d, i) => <div key={d.id || i} className="flex items-center gap-3 rounded-lg border border-[#E4E9F0] p-3"><span className="h-9 w-1 rounded-full" style={{ background: CAT_COLORS[d.type] || '#94A3B8' }} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{d.itemName}</p><p className="text-xs text-[#5B6779]">{d.type} · {fmtQty(d.quantity, getUnit(d))}</p></div><span className="rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: `${statusColor(d)}1F`, color: statusColor(d) }}>{statusLabel(d)}</span></div>)}</div>}
              </section>
            </div>
          </>}

          {/* =====================  DONATE ITEMS + AI SCANNER (merged)  ===================== */}
          {section === 'Donate Items' && <section className="space-y-5">
            {/* control-room header */}
            <div className="ind">
              <div className={`hazard h-2.5 ${scanBusy || speechBusy ? 'moving' : ''}`} style={{ backgroundSize: '48px 100%' }} />
              <div className="grid-bg flex flex-col gap-5 bg-[#0E1726] p-5 text-white sm:p-7 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-start gap-4">
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[3px] border-2 border-white/20 bg-[#F26B1D] text-white"><PackagePlus size={28} /></span>
                  <div className="min-w-0">
                    <p className="mono ind-tag font-semibold">DONATION INTAKE CONSOLE</p>
                    <h2 className="dh mt-1 text-2xl font-bold leading-tight sm:text-3xl">Donate items</h2>
                    <p className="mt-1 max-w-xl text-sm leading-6 text-slate-300">Type the details yourself, or let AI read a photo, a live camera frame or your voice. Every method fills the same manifest.</p>
                  </div>
                </div>
                <div className="w-full shrink-0 rounded-[3px] border border-white/15 bg-black/20 p-3.5 lg:w-72">
                  <div className="mono flex items-center justify-between text-[11px] tracking-wider text-slate-300"><span className="inline-flex items-center gap-1.5"><Gauge size={13} className="text-[#F26B1D]" />MANIFEST READY</span><b className="text-white">{readyCount}/4</b></div>
                  <div className="mt-2.5 flex gap-1.5">{manifestChecks.map(c => <span key={c.label} className={`seg ${c.ok ? 'on' : ''}`} title={c.label} />)}</div>
                  <div className="mono mt-2 flex justify-between text-[10px] text-slate-400">{manifestChecks.map(c => <span key={c.label} className={c.ok ? 'text-[#F9A66E]' : ''}>{c.label}</span>)}</div>
                </div>
              </div>
            </div>

            <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
              {/* ---------- STATION 01: input method ---------- */}
              <div className="ind">
                <div className="ind-head">
                  <span className="inline-flex items-center gap-2.5"><span className={`led ${stationLed}`} /><span className="mono ind-tag font-semibold">STATION 01</span><b className="dh text-base">Choose input method</b></span>
                  <span className="mono hidden text-[10px] tracking-wider text-slate-400 sm:inline">{scanBusy ? 'ANALYZING…' : speechBusy ? 'PARSING…' : cameraActive ? 'CAMERA LIVE' : speechActive ? 'LISTENING' : 'STANDBY'}</span>
                </div>
                <div className="p-4 sm:p-5">
                  <div className="grid grid-cols-4 gap-2" role="tablist" aria-label="Input method">
                    {MODES.map(m => <button key={m.id} type="button" role="tab" aria-selected={scanMode === m.id} onClick={() => changeMode(m.id)} className={`mode-btn ${scanMode === m.id ? 'on' : ''}`}><m.icon size={20} />{m.label}</button>)}
                  </div>

                  <div className="mt-4">
                    {scanMode === 'manual' && <div className="plate p-5">
                      <p className="dh text-lg font-bold">Manual entry</p>
                      <p className="mt-1 text-xs leading-5 text-[#5B6779]">Fill the manifest on the {`right`} (or below on a small screen). The unit is picked for you as soon as you choose an item.</p>
                      <div className="mt-4 border-t border-dashed border-[#9AA5B5] pt-4">
                        <p className="mono text-[10px] font-semibold tracking-[.16em] text-[#5B6779]">FASTER WITH AI</p>
                        <div className="mt-2.5 space-y-2 text-xs">
                          {([['upload', ImagePlus, 'Photo', 'Upload a picture. AI names the item and counts it.'], ['camera', Video, 'Camera', 'Point your webcam or phone camera and capture.'], ['speech', Mic, 'Voice', 'Say what you are donating and where to pick it up.']] as const).map(([id, Icon, t, d]) => <button key={id} type="button" onClick={() => changeMode(id)} className="flex w-full items-center gap-3 rounded-[3px] border border-[#D9DFE7] bg-white p-2.5 text-left transition hover:border-[#F26B1D] hover:bg-orange-50/40"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-[3px] bg-[#0E1726] text-[#F26B1D]"><Icon size={16} /></span><span className="min-w-0 flex-1"><b className="block text-[13px]">{t}</b><span className="text-[#5B6779]">{d}</span></span><ChevronRight size={15} className="shrink-0 text-slate-400" /></button>)}
                        </div>
                      </div>
                    </div>}

                    {scanMode === 'upload' && <div className="space-y-3">
                      <label className="flex min-h-48 cursor-pointer flex-col items-center justify-center rounded-[3px] border-2 border-dashed border-[#9AA5B5] bg-[#F6F8FB] p-6 text-center transition hover:border-[#F26B1D] hover:bg-orange-50/40">
                        <span className="grid h-12 w-12 place-items-center rounded-[3px] bg-[#0E1726] text-[#F26B1D]"><Camera size={22} /></span>
                        <span className="mt-3 text-sm font-bold">Upload item photo</span>
                        <span className="mt-1 text-xs leading-5 text-[#5B6779]">Clear JPG, PNG or WebP. AI identifies the item and estimates the quantity.</span>
                        <input type="file" accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" onChange={onPickImage} />
                      </label>
                      {scanPreview && <img src={scanPreview} alt="Donation scan preview" className="h-52 w-full rounded-[3px] border-2 border-[#0E1726] bg-slate-100 object-contain" />}
                    </div>}

                    {scanMode === 'camera' && <div>
                      <div className="relative overflow-hidden rounded-[3px] border-2 border-[#0E1726] bg-[#0E1726]">
                        <video ref={cameraVideoRef} autoPlay muted playsInline className="aspect-video w-full object-cover" />
                        {!cameraActive && (scanPreview
                          ? <img src={scanPreview} alt="Captured frame" className="absolute inset-0 h-full w-full bg-[#0E1726] object-contain" />
                          : <div className="absolute inset-0 grid place-items-center text-center text-white"><div><Camera size={32} className="mx-auto text-[#F26B1D]" /><p className="mt-2 text-sm">Camera is off</p></div></div>)}
                        {cameraActive && <div className="pointer-events-none absolute inset-4 border border-white/50"><span className="absolute -left-px -top-px h-6 w-6 border-l-2 border-t-2 border-[#F26B1D]" /><span className="absolute -right-px -top-px h-6 w-6 border-r-2 border-t-2 border-[#F26B1D]" /><span className="absolute -bottom-px -left-px h-6 w-6 border-b-2 border-l-2 border-[#F26B1D]" /><span className="absolute -bottom-px -right-px h-6 w-6 border-b-2 border-r-2 border-[#F26B1D]" /></div>}
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-2">
                        <button type="button" onClick={() => void startCamera()} disabled={cameraActive} className="rounded-[3px] border-2 border-[#0E1726] bg-white px-2 py-2.5 text-xs font-bold disabled:opacity-40">Start camera</button>
                        <button type="button" onClick={() => void captureCameraFrame()} disabled={!cameraActive || scanBusy} className="btn !rounded-[3px] px-2 py-2.5 text-xs">Capture</button>
                        <button type="button" onClick={stopCamera} disabled={!cameraActive} className="rounded-[3px] border-2 border-rose-300 bg-white px-2 py-2.5 text-xs font-bold text-rose-600 disabled:opacity-40">Stop</button>
                      </div>
                      <p className="mt-2 text-[11px] text-[#5B6779]">Your browser asks for camera permission. Live capture needs HTTPS or localhost.</p>
                    </div>}

                    {scanMode === 'speech' && <div className="plate p-4 sm:p-5">
                      <div className="flex items-start gap-3"><span className={`grid h-11 w-11 shrink-0 place-items-center rounded-[3px] ${speechActive ? 'bg-rose-600 text-white' : 'bg-[#0E1726] text-[#F26B1D]'}`}><Mic size={20} /></span><div><p className="dh text-lg font-bold">Voice assistant</p><p className="mt-0.5 text-xs leading-5 text-[#5B6779]">Say it naturally: “I want to donate five good condition shirts, pickup at 12 Main Street tomorrow.”</p></div></div>
                      <div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={startSpeechRecognition} disabled={speechActive} className="btn !rounded-[3px] px-3 py-2.5 text-xs disabled:opacity-40">Start speaking</button><button type="button" onClick={stopSpeechRecognition} disabled={!speechActive} className="rounded-[3px] border-2 border-[#0E1726] bg-white px-3 py-2.5 text-xs font-bold disabled:opacity-40">Stop listening</button></div>
                      <textarea value={speechTranscript} onChange={e => setSpeechTranscript(e.target.value)} rows={4} placeholder="Your transcript appears here. You can edit it…" className="field mt-3 resize-y" />
                      <button type="button" onClick={() => void processSpeechDonation()} disabled={speechBusy || !speechTranscript.trim()} className="submit-bar mt-3 !py-3 !text-xs">{speechBusy ? 'Understanding donation…' : <><Sparkles size={15} /> Understand & fill manifest</>}</button>
                      <p className="mt-2 text-[11px] text-[#5B6779]">Speech-to-text runs in your browser. Only the transcript goes to the secure backend.</p>
                    </div>}
                  </div>

                  {scanBusy && <div className="mt-4 flex items-center justify-center gap-3 rounded-[3px] border-2 border-[#F26B1D] bg-orange-50 p-3.5 text-sm font-semibold text-[#A9470B]"><span className="h-5 w-5 animate-spin rounded-full border-2 border-orange-200 border-t-[#F26B1D]" />AI is analyzing your item…</div>}

                  {scanResult && <div className="mt-4 rounded-[3px] border-2 border-[#0E1726] bg-white">
                    <div className="flex items-center justify-between gap-2 bg-[#0F9D8A] px-3 py-1.5 text-white"><span className="mono text-[10px] font-semibold tracking-[.16em]">AI READING</span><span className="mono text-[11px] font-semibold">{Math.round((Number(scanResult.confidence) || 0) * 100)}% CONFIDENCE</span></div>
                    <div className="p-3.5">
                      <h3 className="dh text-xl font-bold">{scanResult.itemName === 'Others' ? (scanResult.customName || 'Other item') : scanResult.itemName}</h3>
                      <p className="mt-0.5 text-xs text-[#5B6779]">{ITEM_TO_CATEGORY[scanResult.itemName] || 'Other'} · {scanResult.condition || 'Good'} · {fmtQty(scanResult.quantity || 1, scanResult.unit || unitFor(scanResult.itemName))}</p>
                      {scanResult.description && <p className="mt-2 text-xs leading-5 text-[#5B6779]">{scanResult.description}</p>}
                      <div className="mt-3 flex gap-2">
                        <button type="button" onClick={reapplyScanToManifest} title="Copies the AI values (item, quantity, unit, condition) back into the manifest form" className="flex flex-1 items-center justify-center gap-1.5 rounded-[3px] border-2 border-[#0E1726] bg-white px-3 py-2 text-xs font-bold hover:bg-slate-50"><RefreshCw size={13} /> Re-apply to manifest</button>
                        <button type="button" onClick={() => { setScanResult(null); setScanPreview(null); setAiFilled(false); setReapplyMsg(''); }} className="rounded-[3px] border-2 border-[#D9DFE7] px-3 py-2 text-xs font-semibold text-[#5B6779] hover:bg-slate-50">Clear</button>
                      </div>
                      {reapplyMsg && <p role="status" className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700"><CheckCircle2 size={13} />{reapplyMsg}</p>}
                      <p className="mt-2 text-[11px] leading-4 text-[#5B6779]">Edited the manifest by hand? Re-apply puts the original AI values back.</p>
                    </div>
                  </div>}

                  <p className="mt-4 border-t border-[#EDF0F4] pt-3 text-[11px] leading-5 text-[#5B6779]">AI output is an estimate. Confirm item, quantity, condition and pickup details before submitting. Items should be clean, safe and not expired.</p>
                </div>
              </div>

              {/* ---------- STATION 02: manifest ---------- */}
              <div className={`ind ${manifestFlash ? 'flash' : ''}`} ref={manifestRef}>
                <div className="ind-head">
                  <span className="inline-flex items-center gap-2.5"><span className={`led ${readyCount === 4 ? 'on' : ''}`} /><span className="mono ind-tag font-semibold">STATION 02</span><b className="dh text-base">Donation manifest</b></span>
                  {aiFilled ? <span className="mono inline-flex items-center gap-1.5 rounded-sm bg-[#F26B1D] px-2 py-1 text-[10px] font-semibold tracking-wider text-white"><Sparkles size={11} />AI-FILLED · VERIFY</span> : <span className="mono hidden text-[10px] tracking-wider text-slate-400 sm:inline">{readyCount === 4 ? 'READY TO SUBMIT' : 'AWAITING DATA'}</span>}
                </div>
                <form onSubmit={submitDonation} className="space-y-5 p-4 sm:p-6">
                  <div><label className="mb-1.5 block text-xs font-semibold">Item (50 available)</label>
                    <select required value={itemName} onChange={e => { setItemName(e.target.value); setUnit(unitFor(e.target.value)); }} className="field">
                      <option value="">Select an item</option>
                      {Object.entries(ITEM_GROUPS).map(([g, items]) => <optgroup key={g} label={g}>{items.map(i => <option key={i} value={i}>{i}</option>)}</optgroup>)}
                      <option value="Others">Others</option>
                    </select>
                    {itemName && itemName !== 'Others' && <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-[#5B6779]"><span className="h-2 w-2 rounded-sm" style={{ background: CAT_COLORS[ITEM_TO_CATEGORY[itemName]] || '#94A3B8' }} />Category: {ITEM_TO_CATEGORY[itemName]}</p>}
                  </div>
                  {itemName === 'Others' && <div><label className="mb-1.5 block text-xs font-semibold">Item name</label><input value={customItem} onChange={e => setCustomItem(e.target.value)} maxLength={80} placeholder="Type the item you want to donate" className="field" /></div>}
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div><label className="mb-1.5 block text-xs font-semibold">Quantity</label>
                      <input type="number" min="1" max="10000" value={quantity} onChange={e => setQuantity(e.target.value)} className="field" /></div>
                    <div><label className="mb-1.5 block text-xs font-semibold">Unit</label>
                      <select value={unit} onChange={e => setUnit(e.target.value)} className="field">{UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select></div>
                    <div><label className="mb-1.5 block text-xs font-semibold">Condition</label>
                      <select value={condition} onChange={e => setCondition(e.target.value)} className="field"><option>New</option><option>Like new</option><option>Good</option><option>Fair</option></select></div>
                  </div>
                  <div className="border-t border-dashed border-[#9AA5B5] pt-5">
                    <p className="mono mb-3 text-[10px] font-semibold tracking-[.16em] text-[#5B6779]">PICKUP DETAILS</p>
                    <div className="space-y-4">
                      <div className="sm:col-span-2"><PickupLocationPicker address={pickupAddress} onAddressChange={setPickupAddress} point={pickupPoint} onPointChange={setPickupPoint} /><p className="mt-1 text-[10px] text-[#5B6779]">The selected map/live-location coordinates are saved with this donation and shared with matched NGOs.</p></div>
                      <div><label className="mb-1.5 block text-xs font-semibold">Preferred pickup date</label><input type="date" min={new Date().toISOString().slice(0, 10)} value={pickupDate} onChange={e => setPickupDate(e.target.value)} className="field" /></div>
                    </div>
                  </div>
                  <button disabled={busy} className="submit-bar"><PackagePlus size={18} /> {busy ? 'Saving donation…' : 'Submit donation'}</button>
                  <p className="text-[11px] text-[#5B6779]">Your donation starts with Pending status and is reviewed before pickup.</p>
                </form>
              </div>
            </div>
          </section>}

          {section === 'My Donations' && <section className="panel p-5 sm:p-7">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><h2 className="dh text-xl font-bold">My donations</h2><p className="text-xs text-[#5B6779]">{donations.length} total · refreshes every 30 seconds</p></div>
              <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search donations" className="field !pl-9 sm:w-64" /></div></div>
            {visibleDonations.length === 0 ? <div className="py-14 text-center"><History size={30} className="mx-auto text-slate-400" /><p className="mt-3 text-sm font-semibold">No donations to display</p><button onClick={() => setSection('Donate Items')} className="btn mt-4 px-4 py-2.5 text-xs">Donate items</button></div>
              : <div className="mt-5 overflow-x-auto"><table className="w-full min-w-[820px] text-left text-sm"><thead><tr className="border-b border-[#D9DFE7] text-[11px] text-[#5B6779]"><th className="pb-3 font-semibold">Item</th><th className="pb-3 font-semibold">Category</th><th className="pb-3 font-semibold">Quantity</th><th className="pb-3 font-semibold">Status</th><th className="pb-3 font-semibold">Actions</th></tr></thead>
                <tbody>{visibleDonations.map((d, i) => { const photoCount = (d.schedule?.proofs || []).length; return <tr key={d.id || i} className="border-b border-[#EDF0F4]"><td className="py-3.5 font-semibold">{d.itemName}</td><td className="py-3.5"><span className="mr-2 inline-block h-2 w-2 rounded-sm" style={{ background: CAT_COLORS[d.type] || '#94A3B8' }} />{d.type}</td><td className="py-3.5 tabular-nums">{fmtQty(d.quantity, getUnit(d))}</td><td className="py-3.5"><span className="whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: `${statusColor(d)}1F`, color: statusColor(d) }}>{statusLabel(d)}</span></td><td className="py-3.5"><div className="flex flex-wrap items-center gap-2"><button onClick={() => setDetailId(String(d.id))} className="inline-flex items-center gap-1 rounded-md border border-[#D9DFE7] px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50"><Eye size={13} />View details{photoCount > 0 && <span className="ml-0.5 inline-flex items-center gap-0.5 rounded-full bg-[#F26B1D] px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"><Camera size={9} />{photoCount}</span>}</button>{canModify(d) ? <><button disabled={busy} onClick={() => openEdit(d)} className="rounded-md border border-[#D9DFE7] px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">Edit</button><button disabled={busy} onClick={() => void deleteDonation(d)} className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"><Trash2 size={13} />Delete</button></> : <span className="text-[11px] text-[#5B6779]" title="Edit/delete sirf Pending donation par hota hai, jiska pickup schedule na bana ho">Locked</span>}</div></td></tr>; })}</tbody></table></div>}

            {/* ---------- View details: status timeline, pickup info and the proof photos uploaded by the NGO ---------- */}
            {detailDonation && (() => {
              const d = detailDonation; const s = d.schedule; const proofs: any[] = s?.proofs || [];
              const done = isDonationCompleted(d);
              const scheduled = done || s?.status === 'Confirmed' || d.status === 'Scheduled';
              const rejected = s?.status === 'Rejected';
              const steps = [
                { label: 'Donation submitted', note: fmtDateTime(d.createdAt), ok: true },
                { label: 'Pickup scheduled', note: scheduled ? `${fmtDate(s?.pickupDate || d.pickupDate)}${s?.pickupTime ? ` at ${fmtTime(s.pickupTime)}` : ''}` : rejected ? 'NGO declined — please schedule a new pickup from Matches' : s ? 'Waiting for the NGO to confirm' : 'Not scheduled yet', ok: scheduled },
                { label: 'Completed', note: done ? `Received by NGO on ${fmtDateTime(s?.receivedAt)}` : 'Waiting for the NGO to mark it received', ok: done },
              ];
              return <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-slate-950/65 p-4 backdrop-blur-sm" onClick={() => setDetailId(null)}>
                <div onClick={e => e.stopPropagation()} className="my-auto w-full max-w-2xl rounded-xl bg-white p-6 shadow-2xl">
                  <div className="flex items-start justify-between gap-4">
                    <div><p className="text-xs font-semibold text-[#F26B1D]">Donation details</p><h3 className="dh mt-1 text-xl font-bold">{d.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">{d.type} · {fmtQty(d.quantity, getUnit(d))} · {d.condition || 'Good'}</p></div>
                    <div className="flex items-center gap-2"><span className="whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-semibold" style={{ background: `${statusColor(d)}1F`, color: statusColor(d) }}>{statusLabel(d)}</span><button type="button" onClick={() => setDetailId(null)} className="rounded-lg p-2 hover:bg-slate-100" aria-label="Close"><X size={18} /></button></div>
                  </div>

                  <div className="mt-5 rounded-lg border border-[#E4E9F0] bg-[#F6F8FB] p-4">
                    <p className="text-xs font-semibold text-[#5B6779]">Progress</p>
                    <ol className="mt-3 space-y-3">{steps.map((st, i) => <li key={st.label} className="flex items-start gap-3">
                      <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-white ${st.ok ? 'bg-[#0F9D8A]' : 'bg-slate-300'}`}>{st.ok ? <CheckCircle2 size={14} /> : <span className="text-[10px] font-bold">{i + 1}</span>}</span>
                      <span className="min-w-0"><span className={`block text-sm font-semibold ${st.ok ? 'text-[#0E1726]' : 'text-[#5B6779]'}`}>{st.label}</span><span className="block text-xs text-[#5B6779]">{st.note}</span></span>
                    </li>)}</ol>
                  </div>

                  <div className="mt-4 grid gap-3 text-xs sm:grid-cols-3">
                    <div className="sm:col-span-3"><p className="text-[#5B6779]">Pickup location</p><p className="mt-1 flex items-start gap-1.5 font-semibold"><MapPin size={13} className="mt-0.5 shrink-0 text-slate-400" />{s?.pickupAddress || d.pickupAddress || '—'}</p></div>
                    <div><p className="text-[#5B6779]">Pickup date</p><p className="mt-1 font-semibold">{fmtDate(s?.pickupDate || d.pickupDate)}</p></div>
                    <div><p className="text-[#5B6779]">Pickup time</p><p className="mt-1 inline-flex items-center gap-1 font-semibold"><Clock size={12} />{fmtTime(s?.pickupTime)}</p></div>
                    <div><p className="text-[#5B6779]">Condition</p><p className="mt-1 font-semibold">{d.condition || 'Good'}</p></div>
                  </div>
                  {s?.status === 'Confirmed' && s?.ngoPickupLocationLatitude != null && s?.ngoPickupLocationLongitude != null && Number.isFinite(Number(s.ngoPickupLocationLatitude)) && Number.isFinite(Number(s.ngoPickupLocationLongitude)) && <div className="mt-4 overflow-hidden rounded-xl border border-[#D9DFE7]">
                    <div className="bg-[#F6F8FB] px-4 py-3"><p className="flex items-center gap-2 text-xs font-bold text-[#0E1726]"><MapPin size={14} className="text-[#0F9D8A]"/> NGO destination location</p><p className="mt-1 text-[11px] text-[#5B6779]">{s.ngoPickupLocationAddress || 'Location selected by the NGO'}</p></div>
                    <iframe title="NGO destination location map" src={`https://maps.google.com/maps?q=${Number(s.ngoPickupLocationLatitude)},${Number(s.ngoPickupLocationLongitude)}&z=15&output=embed`} className="h-64 w-full border-0" loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
                    <div className="px-4 py-2"><a href={`https://www.google.com/maps?q=${Number(s.ngoPickupLocationLatitude)},${Number(s.ngoPickupLocationLongitude)}`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[#2F5BEA] hover:underline">Open Open NGO destination in Google Maps</a></div>
                  </div>}

                  {s?.note && <p className="mt-3 text-xs text-[#5B6779]">Your note: <span className="font-semibold text-[#0E1726]">{s.note}</span></p>}
                  {s?.ngoResponseNote && <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800"><b>Message from NGO:</b> {s.ngoResponseNote}</p>}

                  <div className="mt-5 border-t border-[#E4E9F0] pt-4">
                    <p className="flex items-center gap-2 text-sm font-bold"><Camera size={16} className="text-[#F26B1D]" /> Delivery proof photos <span className="text-xs font-medium text-[#5B6779]">({proofs.length})</span></p>
                    {proofs.length === 0
                      ? <p className="mt-2 rounded-lg border border-dashed border-[#D9DFE7] p-4 text-center text-xs text-[#5B6779]">{scheduled ? 'The NGO has not uploaded any proof photos yet. They will appear here as soon as the NGO adds them.' : 'Proof photos appear here after the NGO schedules your pickup.'}</p>
                      : <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">{proofs.map((p: any) => <a key={p.id} href={`${API_BASE}/api/proofs/${encodeURIComponent(p.id)}/image`} target="_blank" rel="noreferrer" className="group relative block overflow-hidden rounded-lg border border-[#E4E9F0] bg-slate-100">
                        <img src={`${API_BASE}/api/proofs/${encodeURIComponent(p.id)}/image`} alt={`${p.kind} proof`} loading="lazy" className="aspect-square w-full object-cover transition group-hover:opacity-90" crossOrigin="use-credentials" />
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">{p.kind === 'Pickup' ? 'Pickup photo' : 'Delivery photo'}</span>
                        <span className="block bg-white px-2 py-1 text-[10px] text-[#5B6779]">{fmtDateTime(p.createdAt)}</span>
                      </a>)}</div>}
                  </div>

                  <div className="mt-6 flex justify-end"><button type="button" onClick={() => setDetailId(null)} className="rounded-lg border border-[#D9DFE7] px-4 py-2.5 text-sm font-semibold hover:bg-slate-50">Close</button></div>
                </div>
              </div>;
            })()}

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
                <div>
                  <PickupLocationPicker
                    address={editForm.pickupAddress}
                    onAddressChange={value => setEditForm(f => ({ ...f, pickupAddress: value }))}
                    point={editPoint}
                    onPointChange={setEditPoint}
                  />
                </div>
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
                  <button onClick={() => { setSelectedRequest(r); setRequestDonateQuantity('1'); setRequestPickupAddress(''); setRequestPickupPoint(null); setRequestPickupDate(''); }} className="btn mt-4 flex w-full items-center justify-center gap-2 px-4 py-3 text-sm">Donate to this need <ArrowUpRight size={16} /></button></article>)}</div>}
            {selectedRequest && <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitNgoNeedDonation} className="my-auto w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-[#F26B1D]">Donation pledge</p><h3 className="dh mt-1 text-xl font-bold">{selectedRequest.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">For {selectedRequest.ngoName || 'verified NGO'} · {fmtQty(selectedRequest.remainingQuantity, getUnit(selectedRequest))} remaining</p></div><button type="button" onClick={() => setSelectedRequest(null)} className="rounded-lg p-2 hover:bg-slate-100"><X size={18} /></button></div>
              <div className="mt-5 space-y-4">
                <label className="block text-xs font-semibold">Quantity to donate ({getUnit(selectedRequest)})<input type="number" min="1" max={selectedRequest.remainingQuantity} value={requestDonateQuantity} onChange={e => setRequestDonateQuantity(e.target.value)} className="field mt-1.5" required /></label>
                <div>
                  <p className="mb-1.5 text-xs font-semibold">Your pickup address</p>
                  <PickupLocationPicker
                    address={requestPickupAddress}
                    onAddressChange={setRequestPickupAddress}
                    point={requestPickupPoint}
                    onPointChange={setRequestPickupPoint}
                  />
                </div>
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

                  <div className="mt-3 overflow-hidden rounded-xl border border-[#D9DFE7] bg-[#F6F8FB]">
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                      <p className="inline-flex items-center gap-2 text-xs font-semibold"><MapPin size={14} className="text-[#F26B1D]"/> Your pickup location</p>
                      <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((s?.pickupLatitude != null && s?.pickupLongitude != null) ? `${s.pickupLatitude},${s.pickupLongitude}` : (d.pickupLatitude != null && d.pickupLongitude != null) ? `${d.pickupLatitude},${d.pickupLongitude}` : (s?.pickupAddress || d.pickupAddress || r.location || 'India'))}`} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-[#2F5BEA] hover:underline">Open in Google Maps</a>
                    </div>
                    <p className="px-3 pb-2 text-[11px] text-[#5B6779]">{s?.pickupAddress || d.pickupAddress || 'Pickup address not added yet'}</p>
                    <iframe title={`Pickup location map for ${d.itemName}`} src={`https://maps.google.com/maps?q=${encodeURIComponent((s?.pickupLatitude != null && s?.pickupLongitude != null) ? `${s.pickupLatitude},${s.pickupLongitude}` : (d.pickupLatitude != null && d.pickupLongitude != null) ? `${d.pickupLatitude},${d.pickupLongitude}` : (s?.pickupAddress || d.pickupAddress || r.location || 'India'))}&z=16&output=embed`} className="h-52 w-full border-0" loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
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

            {scheduleTarget && <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-slate-950/65 p-4 backdrop-blur-sm"><form onSubmit={submitSchedule} className="my-auto w-full max-w-lg rounded-xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-[#F26B1D]">Schedule delivery</p><h3 className="dh mt-1 text-xl font-bold">{scheduleTarget.donation.itemName}</h3><p className="mt-1 text-xs text-[#5B6779]">Pickup for {scheduleTarget.request.ngoName || 'verified NGO'} · {fmtQty(scheduleTarget.matchedQty, getUnit(scheduleTarget.donation))}</p></div><button type="button" onClick={() => setScheduleTarget(null)} className="rounded-lg p-2 hover:bg-slate-100"><X size={18} /></button></div>
              <div className="mt-5 space-y-4">
                <div>
                  <p className="mb-1.5 text-xs font-semibold">Pickup location</p>
                  <AddressAutocomplete
                    value={schedAddress}
                    onChange={value => { setSchedAddress(value); setSchedPoint(null); setSchedLocationError(''); }}
                    onSelect={hit => { setSchedAddress(hit.address); setSchedPoint({ latitude: hit.latitude, longitude: hit.longitude }); setSchedLocationError(''); }}
                    required
                    placeholder="Start typing: area, street, city or PIN code"
                  />
                  <button type="button" onClick={useScheduleLiveLocation} disabled={schedLocating} className="mt-2 inline-flex items-center gap-2 rounded-lg bg-[#F26B1D] px-3 py-2 text-xs font-bold text-white transition hover:bg-[#DE5C13] disabled:cursor-not-allowed disabled:opacity-60"><MapPin size={14}/>{schedLocating ? 'Detecting live location…' : 'Use Live Location'}</button>
                  {schedLocationError && <p role="status" className={`mt-2 text-xs font-medium ${schedLocationError.startsWith('Precise GPS') ? 'text-emerald-700' : 'text-rose-600'}`}>{schedLocationError}</p>}
                  {(schedPoint || schedAddress.trim().length >= 5) && <div className="mt-3 overflow-hidden rounded-xl border border-[#D9DFE7] bg-[#F6F8FB]">
                    <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold"><span className="inline-flex items-center gap-2"><MapPin size={13} className="text-[#F26B1D]"/> Pickup map preview</span>{schedPoint && <span className="text-[10px] font-medium text-emerald-700">Coordinates selected</span>}</div>
                    <iframe title="Donor pickup location map" src={`https://maps.google.com/maps?q=${encodeURIComponent(schedPoint ? `${schedPoint.latitude},${schedPoint.longitude}` : schedAddress)}&z=16&output=embed`} className="h-52 w-full border-0" loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
                  </div>}
                </div>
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