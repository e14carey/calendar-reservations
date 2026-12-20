export type CalendarReservationNight = {
  date: string;
  status: string;
  note?: string;
  reservationId?: string;
};

type Event = { uid: string; start: string; end: string; note: string };

const nextDate = (date: string) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
};

const escapeText = (value: string) => value
  .replace(/\\/g, "\\\\")
  .replace(/\r?\n/g, "\\n")
  .replace(/,/g, "\\,")
  .replace(/;/g, "\\;");

function foldLine(value: string) {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let line = "";
  let bytes = 0;
  for (const character of value) {
    const width = encoder.encode(character).length;
    if (bytes + width > 75) {
      parts.push(line);
      line = " ";
      bytes = 1;
    }
    line += character;
    bytes += width;
  }
  parts.push(line);
  return parts.join("\r\n");
}

function makeEvents(entries: CalendarReservationNight[], year: number): Event[] {
  const first = `${year}-01-01`;
  const afterLast = `${year + 1}-01-01`;
  const reservations = new Map<string, CalendarReservationNight[]>();
  for (const night of entries) {
    if (night.status !== "reserved" || night.date < first || night.date >= afterLast) continue;
    const groupKey = night.reservationId ? `reservation:${night.reservationId}` : `legacy:${night.note ?? ""}`;
    const nights = reservations.get(groupKey) ?? [];
    nights.push(night);
    reservations.set(groupKey, nights);
  }

  const events: Event[] = [];
  for (const [groupKey, nights] of reservations) {
    nights.sort((left, right) => left.date.localeCompare(right.date));
    let run: CalendarReservationNight[] = [];
    const saveRun = () => {
      if (!run.length) return;
      const start = run[0].date;
      const end = nextDate(run[run.length - 1].date);
      events.push({ uid: `${encodeURIComponent(groupKey)}-${start}@house-calendar`, start, end, note: run.find((night) => night.note?.trim())?.note?.trim() ?? "" });
      run = [];
    };
    for (const night of nights) {
      if (run.length && nextDate(run[run.length - 1].date) !== night.date) saveRun();
      run.push(night);
    }
    saveRun();
  }
  return events.sort((left, right) => left.start.localeCompare(right.start));
}

export function buildReservationCalendar(entries: CalendarReservationNight[], year: number) {
  const events = makeEvents(entries, year);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//House Calendar//Reservation Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...events.flatMap((event) => [
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${event.start.replace(/-/g, "")}`,
      `DTEND;VALUE=DATE:${event.end.replace(/-/g, "")}`,
      "SUMMARY:Reservation",
      ...(event.note ? [`DESCRIPTION:${escapeText(event.note)}`] : []),
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ];
  return { content: `${lines.map(foldLine).join("\r\n")}\r\n`, eventCount: events.length };
}
