import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { collection, doc, getDocs, onSnapshot, query, where } from "firebase/firestore";
import { Activity, ArrowDownToLine, ArrowLeft, ArrowRight, CalendarDays, Check, ChevronDown, CircleHelp, CloudSun, Droplets, LogOut, Plus, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { auth, call, db, signInWithGoogle, signOut } from "./firebase";
import { buildReservationCalendar } from "./calendarExport";

type Role = "admin" | "user";
type Status = "available" | "reserved" | "blocked" | "cleaning";
type Member = { uid: string | null; email: string; role: Role; active: boolean; displayName?: string };
type Availability = { date: string; status: Status; note: string; reservationId?: string; updatedAt?: { toDate?: () => Date }; updatedByEmail?: string };
type Assignment = { month: string; groupId: string | null };
type HouseGroup = { id: string; name: string; emails: string[] };
type Audit = { id: string; email: string; action: string; details: Record<string, unknown>; at: string | null };
type AdminData = { users: Member[]; audit: Audit[]; groups: HouseGroup[]; specialGroups: Record<string, string | null> };
type Selection = { start: string; checkout?: string } | null;

// Customize these for your property.
const PROPERTY_NAME = "The House";
const PROPERTY_LOCATION = "New York, NY";
const PROPERTY_LATITUDE = "40.7128";
const PROPERTY_LONGITUDE = "-74.0060";
const propertyZone = "America/New_York";
type MonthlyWeather = { high: number; low: number; precipitation: number };
type WeatherState = { months: MonthlyWeather[]; years: string; error: boolean } | null;
const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dateFormatter = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const weekdayFormatter = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const statusLabel: Record<Status, string> = { available: "Available", reserved: "Reserved", blocked: "Blocked", cleaning: "Cleaner's Day" };

const iso = (date: Date) => date.toISOString().slice(0, 10);
const monthFor = (date: string) => date.slice(0, 7);
const monthDate = (month: string) => new Date(`${month}-01T12:00:00Z`);
const addMonths = (month: string, amount: number) => {
  const date = monthDate(month);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return iso(date).slice(0, 7);
};
const todayInZone = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: propertyZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
};
const dayCount = (first: string, last: string) => (Date.parse(`${last}T12:00:00Z`) - Date.parse(`${first}T12:00:00Z`)) / 86_400_000;
const humanDate = (value: string) => dateFormatter.format(new Date(`${value}T12:00:00Z`));
const auditDescription = (event: Audit) => {
  const details = event.details;
  if (event.action === "availability_changed") return `Updated ${String(details.startDate)} to ${String(details.checkoutDate)} · ${String(details.status)}`;
  if (event.action === "availability_removed") return `Cleared ${String(details.startDate)} to ${String(details.checkoutDate)}`;
  if (event.action === "month_assignment_changed") return `Changed ${String(details.month)} owner to ${details.groupId ? String(details.groupId) : "no group"}`;
  if (event.action === "group_changed") return `Updated ${String(details.name)} group membership`;
  if (event.action === "special_group_changed") return `Changed special group for ${String(details.year)}`;
  return `Changed access for ${String(details.email)}`;
};
const explainError = (error: unknown) => {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    if (error.code === "auth/unauthorized-domain") {
      return "This website is not authorized for sign-in. Add this site's domain to Firebase Authentication’s authorized domains.";
    }
    if (error.code.startsWith("functions/") && "message" in error && typeof error.message === "string") return error.message;
    return `Sign-in failed (${error.code}). Please try again or contact the site administrator.`;
  }
  return "Sign-in failed. Please try again or contact the site administrator.";
};

function Login({ message, busy, onLogin }: { message: string; busy: boolean; onLogin: () => void }) {
  return <main className="login-page"><section className="login-card">
    <div className="brand-mark"><CalendarDays size={20} strokeWidth={1.8} /></div>
    <span className="eyebrow">{PROPERTY_NAME.toUpperCase()} · PRIVATE CALENDAR</span>
    <h1>Welcome back<br />to {PROPERTY_NAME}.</h1>
    <p>Sign in with your approved Google account to view the calendar.</p>
    <button className="google-button" onClick={onLogin} disabled={busy}><GoogleGlyph />{busy ? "Opening Google…" : "Continue with Google"}</button>
    <div className="login-lock"><ShieldCheck size={14} /> Access is limited to invited members</div>
    {message && <p className="error-text login-error">{message}</p>}
  </section><div className="login-footer">A shared home, thoughtfully organized.</div></main>;
}

function GoogleGlyph() {
  return <svg aria-hidden="true" viewBox="0 0 48 48" width="18" height="18"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.6 27.6a12 12 0 0 1 0-7.2v-5.2H5.8a20 20 0 0 0 0 17.6l6.8-5.2Z"/><path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 6 29.5 4 24 4A20 20 0 0 0 5.8 15.2l6.8 5.2C14.2 15.6 18.7 12 24 12Z"/></svg>;
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [member, setMember] = useState<(Member & { uid: string }) | null>(null);
  const [month, setMonth] = useState(todayInZone().slice(0, 7));
  const [availability, setAvailability] = useState<Record<string, Availability>>({});
  const [assignments, setAssignments] = useState<Record<string, Assignment>>({});
  const [groups, setGroups] = useState<HouseGroup[]>([]);
  const [adminData, setAdminData] = useState<AdminData>({ users: [], audit: [], groups: [], specialGroups: {} });
  const [selection, setSelection] = useState<Selection>(null);
  const [status, setStatus] = useState<Status>("reserved");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [profileDraft, setProfileDraft] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [weather, setWeather] = useState<WeatherState>(null);
  const sessionEpoch = useRef(0);

  const monthDays = useMemo(() => {
    const first = monthDate(month);
    const offset = first.getUTCDay();
    const start = new Date(first);
    start.setUTCDate(first.getUTCDate() - offset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setUTCDate(start.getUTCDate() + index);
      return iso(date);
    });
  }, [month]);
  const visibleStart = monthDays[0];
  const visibleEnd = monthDays[monthDays.length - 1];

  const clearPrivateData = useCallback(() => {
    sessionEpoch.current += 1;
    setAvailability({}); setAssignments({}); setGroups([]);
    setAdminData({ users: [], audit: [], groups: [], specialGroups: {} }); setSelection(null); setNote("");
    setBusy(false);
    setProfileDraft(""); setProfileMessage(""); setShowAccount(false);
    setShowAdmin(false); setShowHistory(false); setNotice("");
  }, []);

  useEffect(() => onAuthStateChanged(auth, async (nextUser) => {
    clearPrivateData();
    const requestEpoch = sessionEpoch.current;
    setUser(nextUser);
    setMember(null);
    if (!nextUser) { clearPrivateData(); setLoading(false); return; }
    setError("");
    setLoading(true);
    try {
      const result = await call<void, { uid: string; email: string; role: Role; displayName?: string }>("bootstrapSession")(undefined);
      if (sessionEpoch.current !== requestEpoch) return;
      setMember({ uid: result.data.uid, email: result.data.email, role: result.data.role, active: true, displayName: result.data.displayName });
      setProfileDraft(result.data.displayName ?? "");
    } catch (cause) {
      if (sessionEpoch.current !== requestEpoch) return;
      setError(explainError(cause));
      clearPrivateData();
      await signOut(auth);
    } finally { setLoading(false); }
  }), [clearPrivateData]);

  const handleReadError = useCallback((cause: unknown) => {
    const permissionDenied = typeof cause === "object" && cause !== null && "code" in cause && cause.code === "permission-denied";
    if (permissionDenied) {
      clearPrivateData();
      setMember(null);
      setError("Your access was removed. Contact a house administrator if you think this is a mistake.");
      void signOut(auth).catch(() => undefined);
    } else setError(explainError(cause));
  }, [clearPrivateData]);

  useEffect(() => {
    if (!member) return;
    return onSnapshot(doc(db, "members", member.uid), (snapshot) => {
      if (!snapshot.exists() || snapshot.data().active !== true) handleReadError({ code: "permission-denied" });
    }, handleReadError);
  }, [member, handleReadError]);

  useEffect(() => {
    if (!member) return;
    let stopped = false;
    const verifySession = async () => {
      try {
        const result = await call<void, { uid: string; email: string; role: Role; displayName?: string }>("validateSession")(undefined);
        if (stopped) return;
        if (result.data.role !== member.role || result.data.displayName !== member.displayName) {
          setMember({ ...member, role: result.data.role, displayName: result.data.displayName });
          if (result.data.role !== "admin") { setAdminData({ users: [], audit: [], groups: [], specialGroups: {} }); setShowAdmin(false); setShowHistory(false); }
        }
      } catch (cause) {
        if (stopped) return;
        const code = typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "";
        if (code.endsWith("permission-denied") || code.endsWith("unauthenticated")) handleReadError({ code: "permission-denied" });
        else console.error("Unable to revalidate the current session", cause);
      }
    };
    const timer = window.setInterval(() => { void verifySession(); }, 30_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [member, handleReadError]);

  useEffect(() => {
    if (!member) { setAvailability({}); setAssignments({}); setGroups([]); return; }
    const listenerEpoch = sessionEpoch.current;
    const visibleAvailability = query(collection(db, "availability"), where("date", ">=", visibleStart), where("date", "<=", visibleEnd));
    const stopAvailability = onSnapshot(visibleAvailability, (snapshot) => {
      if (sessionEpoch.current !== listenerEpoch) return;
      const items: Record<string, Availability> = {};
      snapshot.forEach((document) => { items[document.id] = document.data() as Availability; });
      setAvailability(items);
    }, handleReadError);
    const stopAssignments = onSnapshot(collection(db, "assignments"), (snapshot) => {
      if (sessionEpoch.current !== listenerEpoch) return;
      const items: Record<string, Assignment> = {};
      snapshot.forEach((document) => { items[document.id] = document.data() as Assignment; });
      setAssignments(items);
    }, handleReadError);
    const stopGroups = onSnapshot(collection(db, "groups"), (snapshot) => {
      if (sessionEpoch.current !== listenerEpoch) return;
      const groupItems = snapshot.docs.map((item) => ({ id: item.id, name: item.data().name as string, emails: item.data().emails as string[] ?? [] }));
      setGroups(groupItems);
    }, handleReadError);
    return () => { stopAvailability(); stopAssignments(); stopGroups(); };
  }, [member, visibleStart, visibleEnd, handleReadError]);

  useEffect(() => {
    if (!member || member.role !== "admin") return;
    void refreshAdminData();
  }, [member, showAdmin, showHistory]);

  useEffect(() => {
    if (!member) { setWeather(null); return; }
    const currentYear = Number(todayInZone().slice(0, 4));
    const firstYear = currentYear - 5;
    const lastYear = currentYear - 1;
    const controller = new AbortController();
    const params = new URLSearchParams({
      latitude: PROPERTY_LATITUDE,
      longitude: PROPERTY_LONGITUDE,
      start_date: `${firstYear}-01-01`,
      end_date: `${lastYear}-12-31`,
      daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
      temperature_unit: "fahrenheit",
      precipitation_unit: "inch",
      timezone: propertyZone,
    });
    fetch(`https://archive-api.open-meteo.com/v1/archive?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Weather data is unavailable");
        return response.json() as Promise<{ daily?: { time?: string[]; temperature_2m_max?: (number | null)[]; temperature_2m_min?: (number | null)[]; precipitation_sum?: (number | null)[] } }>;
      })
      .then(({ daily }) => {
        if (!daily?.time || !daily.temperature_2m_max || !daily.temperature_2m_min || !daily.precipitation_sum) throw new Error("Weather data is incomplete");
        const monthly: MonthlyWeather[] = Array.from({ length: 12 }, (_, index) => {
          const maxes: number[] = [];
          const mins: number[] = [];
          const precipitationByYear: Record<string, number> = {};
          daily.time!.forEach((date, dayIndex) => {
            if (Number(date.slice(5, 7)) !== index + 1) return;
            const high = daily.temperature_2m_max![dayIndex];
            const low = daily.temperature_2m_min![dayIndex];
            const precipitation = daily.precipitation_sum![dayIndex];
            if (typeof high === "number") maxes.push(high);
            if (typeof low === "number") mins.push(low);
            if (typeof precipitation === "number") {
              const year = date.slice(0, 4);
              precipitationByYear[year] = (precipitationByYear[year] ?? 0) + precipitation;
            }
          });
          const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
          const monthlyTotals = Object.values(precipitationByYear);
          return { high: mean(maxes), low: mean(mins), precipitation: mean(monthlyTotals) };
        });
        setWeather({ months: monthly, years: `${firstYear}–${lastYear}`, error: false });
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setWeather({ months: [], years: `${firstYear}–${lastYear}`, error: true });
      });
    return () => controller.abort();
  }, [member]);

  async function refreshAdminData() {
    const requestEpoch = sessionEpoch.current;
    try {
      const result = await call<void, AdminData>("listAdminData")(undefined);
      if (sessionEpoch.current === requestEpoch) setAdminData(result.data);
    } catch (cause) { setError(explainError(cause)); }
  }

  const canEdit = (rangeMonths: string[]) => member?.role === "admin" || rangeMonths.every((key) => {
    const groupId = assignments[key]?.groupId;
    return Boolean(groupId && groups.find((group) => group.id === groupId)?.emails.includes(member?.email.toLowerCase() ?? ""));
  });
  const currentAssignment = assignments[month];
  const isAssigned = canEdit([month]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const displayName = profileDraft.trim();
    if (!displayName || displayName.length > 80) { setProfileMessage("Enter a name of 1 to 80 characters."); return; }
    setProfileSaving(true); setProfileMessage("");
    try {
      await call<{ displayName: string }, { displayName: string }>("updateProfile")({ displayName });
      setMember((current) => current ? { ...current, displayName } : current);
      setProfileDraft(displayName);
      setProfileMessage("Profile updated.");
    } catch (cause) { setProfileMessage(explainError(cause)); }
    finally { setProfileSaving(false); }
  }

  function selectDate(date: string) {
    setNotice(""); setError("");
    if (!selection || selection.checkout || date <= selection.start) {
      setSelection({ start: date });
      setNote(availability[date]?.note ?? "");
      setStatus(availability[date]?.status ?? "reserved");
      return;
    }
    const next = { ...selection, checkout: date };
    const months = Array.from({ length: dayCount(next.start, date) }, (_, index) => {
      const current = new Date(`${next.start}T12:00:00Z`); current.setUTCDate(current.getUTCDate() + index); return iso(current).slice(0, 7);
    });
    if (!canEdit([...new Set(months)])) { setError("You need access to every month touched by this date range."); setSelection(null); return; }
    setSelection(next);
    const existing = availability[next.start];
    setStatus(existing?.status ?? "reserved"); setNote(existing?.note ?? "");
  }

  async function saveAvailability() {
    if (!selection?.checkout) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await call<{ startDate: string; checkoutDate: string; status: Status; note: string }, { nights: number; reservationId: string | null }>("setAvailability")({ startDate: selection.start, checkoutDate: selection.checkout, status, note });
      setNotice(`${result.data.nights} ${result.data.nights === 1 ? "night" : "nights"} updated.`); setSelection(null); setNote("");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function clearAvailability() {
    if (!selection?.checkout) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await call<{ startDate: string; checkoutDate: string }, { nights: number }>("removeAvailability")({ startDate: selection.start, checkoutDate: selection.checkout });
      setNotice("Availability cleared."); setSelection(null); setNote("");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function addUser(event: FormEvent) {
    event.preventDefault(); if (!newEmail.trim()) return;
    setBusy(true); setError("");
    try {
      await call<{ email: string; role: Role; active: boolean }, { ok: boolean }>("setApprovedUser")({ email: newEmail.trim(), role: "user", active: true });
      setNewEmail(""); await refreshAdminData(); setNotice("Member invited. They can sign in with this Google account.");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function setUserAccess(person: Member, active: boolean) {
    setBusy(true); setError("");
    try {
      await call<{ email: string; role: Role; active: boolean }, { ok: boolean }>("setApprovedUser")({ email: person.email, role: person.role, active });
      await refreshAdminData(); setNotice(active ? "Access restored." : "Access removed.");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function setUserRole(person: Member, role: Role) {
    setBusy(true); setError("");
    try {
      await call<{ email: string; role: Role; active: boolean }, { ok: boolean }>("setApprovedUser")({ email: person.email, role, active: person.active });
      await refreshAdminData(); setNotice(role === "admin" ? "Administrator access granted." : "Administrator access removed.");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function assignGroup(groupId: string | null) {
    if (!member || member.role !== "admin") return;
    setBusy(true); setError("");
    try {
      await call<{ month: string; groupId: string | null }, { ok: boolean }>("assignMonth")({ month, groupId });
      await refreshAdminData(); setNotice("Month group updated.");
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function saveGroup(group: HouseGroup, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("group-name") ?? "");
    const emails = String(form.get("group-emails") ?? "").split(/[\n,;]+/).map((value) => value.trim()).filter(Boolean);
    setBusy(true); setError("");
    try {
      await call<{ groupId: string; name: string; emails: string[] }, { ok: boolean }>("setGroup")({ groupId: group.id, name, emails });
      await refreshAdminData();
      setNotice(`${name.trim()} updated.`);
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function saveSpecialGroup(groupId: string) {
    const year = Number(month.slice(0, 4));
    setBusy(true); setError("");
    try {
      await call<{ year: number; groupId: string | null }, { ok: boolean }>("setSpecialGroup")({ year, groupId: groupId || null });
      await refreshAdminData(); setNotice(`Special group updated for ${year}.`);
    } catch (cause) { setError(explainError(cause)); }
    finally { setBusy(false); }
  }

  async function downloadYearCalendar() {
    setBusy(true); setError(""); setNotice("");
    const year = Number(month.slice(0, 4));
    try {
      const yearEntries = query(collection(db, "availability"), where("date", ">=", `${year}-01-01`), where("date", "<=", `${year}-12-31`));
      const snapshot = await getDocs(yearEntries);
      const entries = snapshot.docs.map((item) => item.data() as Availability);
      const calendar = buildReservationCalendar(entries, year);
      const blob = new Blob([calendar.content], { type: "text/calendar;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `reservations-${year}.ics`; link.style.display = "none";
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice(calendar.eventCount
        ? `Calendar downloaded with ${calendar.eventCount} reservation${calendar.eventCount === 1 ? "" : "s"} for ${year}.`
        : `Calendar downloaded; no reservations were found for ${year}.`);
    } catch (cause) {
      setNotice("");
      handleReadError(cause);
    }
    finally { setBusy(false); }
  }

  const resetPanel = () => { setSelection(null); setError(""); setNotice(""); };

  if (loading) return <div className="loading-screen"><div className="spinner" /><span>Preparing your calendar</span></div>;
  if (!user || !member) return <Login message={error} busy={loginBusy} onLogin={async () => { setLoginBusy(true); setError(""); try { await signInWithGoogle(); } catch (cause) { setError(explainError(cause)); } finally { setLoginBusy(false); } }} />;

  return <div className="app-shell">
    <header className="topbar">
      <a className="wordmark" href="#top"><span className="brand-mark small"><CalendarDays size={17} /></span><span>{PROPERTY_NAME.toUpperCase()} <i>·</i> CALENDAR</span></a>
      <div className="topbar-actions">
        {member.role === "admin" && <button className="subtle-button history-toggle" onClick={() => setShowHistory(true)}><Activity size={16} /> Activity</button>}
        {member.role === "admin" && <button className="subtle-button admin-toggle" onClick={() => setShowAdmin(true)}><SlidersHorizontal size={16} /> Manage <span className="admin-pill">ADMIN</span></button>}
        <button className="subtle-button export-toggle" onClick={downloadYearCalendar} disabled={busy} title={`Download ${month.slice(0, 4)} reservations as an importable calendar`}><ArrowDownToLine size={16} /> Download year</button>
        <button className="avatar-button" onClick={() => { setShowAccount(!showAccount); setProfileMessage(""); }} aria-label="Account menu">{(member.displayName?.[0] ?? member.email[0]).toUpperCase()}</button>
        {showAccount && <div className="account-popover"><strong>{member.email}</strong><span>{member.role === "admin" ? "Administrator" : "House member"}</span><form className="profile-form" onSubmit={saveProfile}><label htmlFor="profile-name">Your name</label><input id="profile-name" maxLength={80} value={profileDraft} onChange={(event) => setProfileDraft(event.target.value)} placeholder="How should we display your name?" /><button className="profile-save" type="submit" disabled={profileSaving}>{profileSaving ? "Saving…" : "Save profile"}</button>{profileMessage && <small className={profileMessage === "Profile updated." ? "profile-success" : "profile-error"}>{profileMessage}</small>}</form><button className="profile-signout" onClick={() => signOut(auth)}><LogOut size={15} /> Sign out</button></div>}
      </div>
    </header>

    <main id="top" className="main-layout">
      <section className="house-banner" aria-label={`${PROPERTY_NAME} banner`}>
        <img src="/banner.jpg" alt={`View of ${PROPERTY_NAME}`} />
        <div className="house-banner-shade" />
        <div className="house-banner-title"><span>WELCOME TO</span><h1>{PROPERTY_NAME}</h1></div>
      </section>
      <section className="calendar-column">
        <div className="welcome-line"><span className="eyebrow">SHARED HOUSE · EASTERN TIME</span><span className="live-dot">Live calendar</span></div>
        <div className="calendar-heading">
          <div><h1>Availability</h1><p>See what’s happening at the house.</p></div>
          <div className="month-nav"><button aria-label="Previous month" onClick={() => { setMonth(addMonths(month, -1)); resetPanel(); }}><ArrowLeft size={17} /></button><strong>{monthFormatter.format(monthDate(month))}</strong><button aria-label="Next month" onClick={() => { setMonth(addMonths(month, 1)); resetPanel(); }}><ArrowRight size={17} /></button></div>
        </div>
        <div className="calendar-card">
          <div className="calendar-weekdays">{Array.from({ length: 7 }, (_, i) => <span key={i}>{weekdayFormatter.format(new Date(Date.UTC(2024, 0, 7 + i)))}</span>)}</div>
          <div className="calendar-grid">
            {monthDays.map((date) => {
              const inMonth = monthFor(date) === month;
              const entry = availability[date];
              const isToday = date === todayInZone();
              const isStart = selection?.start === date;
              const isEnd = selection?.checkout === date;
              const inSelectedRange = Boolean(selection?.checkout && date >= selection.start && date < selection.checkout);
              return <button key={date} className={`day-cell ${!inMonth ? "outside" : ""} ${entry ? `has-${entry.status}` : ""} ${isToday ? "today" : ""} ${isStart || isEnd ? "selected" : ""} ${inSelectedRange ? "in-range" : ""}`} onClick={() => selectDate(date)} title={entry?.note || (entry ? statusLabel[entry.status] : "No availability entry")}>
                <span className="day-number">{Number(date.slice(-2))}</span>
                {entry && <span className={`day-status status-${entry.status}`}><span className="status-mark" />{statusLabel[entry.status]}</span>}
                {entry?.note && <span className="day-note">{entry.note}</span>}
              </button>;
            })}
          </div>
          <div className="calendar-legend"><span><i className="legend-dot reserved" />Reserved</span><span><i className="legend-dot blocked" />Blocked</span><span><i className="legend-dot cleaning" />Cleaner's Day</span><span><i className="legend-dot available" />Available</span><span className="timezone-note">Dates shown in property time</span></div>
        </div>
        <div className="calendar-footnote"><CircleHelp size={15} /><span>A stay occupies each night from check-in up to, but not including, checkout.</span></div>
      </section>

      <aside className="side-column">
        <div className="assignment-card">
          <div className="card-icon"><CalendarDays size={18} /></div>
          <div className="card-section-heading"><div><span className="eyebrow">MONTHLY CARE</span><h2>{monthFormatter.format(monthDate(month))}</h2></div><span className="assignment-chevron"><ChevronDown size={15} /></span></div>
          <div className="divider" />
          <span className="field-label">GROUP THIS MONTH</span>
          {groups.length ? <div className="month-group-list">{groups.map((group) => <div className={`month-group-name ${currentAssignment?.groupId === group.id ? "assigned" : ""}`} key={group.id}>{group.name}</div>)}</div> : <div className="empty-assignment"><span className="empty-avatar">–</span><span>No groups configured</span></div>}
          {!currentAssignment?.groupId && groups.length > 0 && <div className="empty-assignment"><span>No group assigned this month</span></div>}
          {member.role === "admin" ? <button className="text-action" onClick={() => setShowAdmin(true)}><SlidersHorizontal size={14} /> Manage month group</button> : <div className="your-access"><span className={`access-indicator ${isAssigned ? "allowed" : ""}`} />{isAssigned ? "You can edit this month" : "View only this month"}</div>}
        </div>

        <div className="edit-card">
          <div className="edit-card-title"><div><span className="eyebrow">CALENDAR UPDATE</span><h2>{selection?.checkout ? "Update dates" : selection ? "Choose checkout" : "Make a change"}</h2></div><span className="edit-icon"><Plus size={17} /></span></div>
          {!selection ? <div className="selection-prompt"><div className="selection-illustration"><CalendarDays size={21} /></div><strong>Select a check-in date</strong><span>Choose any date on the calendar to start a range.</span></div> : <>
            <div className="selected-date-block"><span>{selection.checkout ? "CHECK-IN — CHECKOUT" : "CHECK-IN DATE"}</span><strong>{humanDate(selection.start)}{selection.checkout ? ` — ${humanDate(selection.checkout)}` : ""}</strong>{!selection.checkout && <small>Now select a checkout date.</small>}</div>
            {selection.checkout && <div className="availability-form">
              <label className="field-label" htmlFor="status">AVAILABILITY</label><div className="status-options">{(["reserved", "cleaning", "blocked", "available"] as Status[]).map((item) => <button key={item} className={`status-choice ${status === item ? `active ${item}` : ""}`} onClick={() => setStatus(item)}><i className={`legend-dot ${item}`} />{statusLabel[item]}</button>)}</div>
              <label className="field-label note-label" htmlFor="note">NOTE <span>OPTIONAL</span></label><textarea id="note" maxLength={240} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Add a short note…" rows={3} />
              <div className="form-actions"><button className="save-button" onClick={saveAvailability} disabled={busy}>{busy ? "Saving…" : "Save dates"}</button>{Object.keys(availability).some((date) => date >= selection.start && date < selection.checkout!) && <button className="clear-button" onClick={clearAvailability} disabled={busy}>Clear</button>}<button className="cancel-button" onClick={resetPanel} disabled={busy}>Cancel</button></div>
            </div>}
          </>}
          {(error || notice) && <div className={error ? "inline-error" : "inline-notice"}>{error || notice}</div>}
          <div className="edit-security"><ShieldCheck size={15} /><span>Changes are limited to assigned months and recorded in activity.</span></div>
        </div>

        <section className="weather-card" aria-label={`Average weather for ${monthFormatter.format(monthDate(month))} in ${PROPERTY_LOCATION}`}>
          <div className="weather-icon"><CloudSun size={18} /></div>
          <div className="weather-summary"><span className="eyebrow">{PROPERTY_LOCATION.toUpperCase()} · MONTHLY AVERAGE</span>{weather?.months.length ? <><strong>{Math.round(weather.months[Number(month.slice(5, 7)) - 1].high)}° / {Math.round(weather.months[Number(month.slice(5, 7)) - 1].low)}°F</strong><span>Average daily high / low</span></> : <><strong>{weather?.error ? "Unavailable" : "Loading…"}</strong><span>{weather?.error ? "Weather data could not be loaded" : "Recent historical weather"}</span></>}</div>
          <div className="weather-rain"><Droplets size={15} /><strong>{weather?.months.length ? `${weather.months[Number(month.slice(5, 7)) - 1].precipitation.toFixed(1)} in` : "—"}</strong><span>average monthly rain</span></div>
          <a className="weather-source" href="https://open-meteo.com/en/docs/historical-weather-api" target="_blank" rel="noreferrer">Open-Meteo · {weather?.years ?? "latest five complete years"}</a>
        </section>
        <div className="side-smallprint">{PROPERTY_NAME.toUpperCase()}</div>
      </aside>
    </main>

    {showAdmin && member.role === "admin" && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowAdmin(false); }}><section className="drawer admin-drawer"><div className="drawer-head"><div><span className="eyebrow">HOUSE SETTINGS</span><h2>Manage access</h2></div><button className="icon-button" aria-label="Close" onClick={() => setShowAdmin(false)}><X size={20} /></button></div><div className="drawer-body">
      <div className="drawer-section"><div className="section-title"><div><h3>Invite a member</h3><p>They’ll sign in with this Google email.</p></div><span className="section-count">{adminData.users.filter((person) => person.active).length} active</span></div><form className="invite-form" onSubmit={addUser}><input type="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="name@example.com" /><button className="save-button" disabled={busy}>Invite</button></form></div>
      <div className="drawer-section"><div className="section-title"><div><h3>Approved members</h3><p>Only these Google accounts can open the site.</p></div></div><div className="member-list">{adminData.users.map((person) => <div className={`member-row ${!person.active ? "inactive" : ""}`} key={person.email}><span className="member-avatar">{person.email.slice(0, 1).toUpperCase()}</span><div className="member-info"><strong>{person.email}</strong><span>{person.role === "admin" ? "Administrator" : person.uid ? "House member" : "Invited · not signed in"}</span></div><select className="role-select" aria-label={`Role for ${person.email}`} value={person.role} disabled={busy || !person.active || person.email === member.email} onChange={(event) => setUserRole(person, event.target.value as Role)}><option value="user">Member</option><option value="admin">Admin</option></select><button className={`member-state ${person.active ? "enabled" : "disabled"}`} disabled={busy || person.email === member.email} onClick={() => setUserAccess(person, !person.active)}>{person.active ? "Active" : "Paused"}</button></div>)}</div></div>
      <div className="drawer-section"><div className="section-title"><div><h3>Reservation groups</h3><p>Approval grants viewing access; group membership grants edit access.</p></div></div>{adminData.groups.map((group) => <form className="group-form" key={group.id} onSubmit={(event) => void saveGroup(group, event)}><label>{group.name}<input name="group-name" defaultValue={group.name} maxLength={60} required /></label><label>Gmail addresses <textarea name="group-emails" defaultValue={group.emails.join("\n")} placeholder="person@gmail.com" rows={2} /></label><button className="save-button" disabled={busy}>Save group</button></form>)}</div>
      <div className="drawer-section"><div className="section-title"><div><h3>Monthly ownership</h3><p>One group owns each month. Unassigned months are view only.</p></div></div><div className="assignment-month-head"><button aria-label="Previous month" onClick={() => { setMonth(addMonths(month, -1)); setSelection(null); }}><ArrowLeft size={15} /></button><strong>{monthFormatter.format(monthDate(month))}</strong><button aria-label="Next month" onClick={() => { setMonth(addMonths(month, 1)); setSelection(null); }}><ArrowRight size={15} /></button></div><label className="admin-select-label">Assigned group<select className="group-select" disabled={busy} value={currentAssignment?.groupId ?? ""} onChange={(event) => void assignGroup(event.target.value || null)}><option value="">No group</option>{adminData.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label><label className="admin-select-label special-group-label">Manually assigned two-month group for {month.slice(0, 4)}<select className="group-select" disabled={busy} value={adminData.specialGroups[month.slice(0, 4)] ?? ""} onChange={(event) => void saveSpecialGroup(event.target.value)}><option value="">Not selected</option>{adminData.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label></div>
      {error && <div className="inline-error drawer-error">{error}</div>}
      </div><div className="drawer-foot"><ShieldCheck size={15} /><span>Access changes take effect on the next request.</span><button onClick={() => setShowAdmin(false)}>Done</button></div></section></div>}

    {showHistory && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowHistory(false); }}><section className="drawer history-drawer"><div className="drawer-head"><div><span className="eyebrow">RECENT CHANGES</span><h2>Activity</h2></div><button className="icon-button" aria-label="Close" onClick={() => setShowHistory(false)}><X size={20} /></button></div><div className="drawer-body"><p className="history-intro">A shared record of calendar and access updates.</p>{adminData.audit.length ? <div className="activity-list">{adminData.audit.map((event) => <div className="activity-row" key={event.id}><span className="activity-dot" /><div><strong>{event.email}</strong><p>{auditDescription(event)}</p><time>{event.at ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.at)) : "Just now"}</time></div></div>)}</div> : <div className="activity-empty"><Activity size={23} /><strong>No changes yet</strong><span>Updates will show here as the calendar is used.</span></div>}</div><div className="drawer-foot"><ShieldCheck size={15} /><span>Activity is visible to administrators.</span></div></section></div>}

    {notice && !selection && <div className="toast"><Check size={16} />{notice}<button aria-label="Dismiss" onClick={() => setNotice("")}><X size={15} /></button></div>}
  </div>;
}

export default App;
