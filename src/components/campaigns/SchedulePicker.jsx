"use client";

import { COMMON_TIMEZONES, formatInZone, isValidTimezone, localToUtc } from "@/lib/utils/timezone";

/**
 * Date + time + timezone. Shows what the choice means in UTC and in the display timezone, so nobody is surprised.
 * value: { local: "2026-12-10T10:00", timezone: "Asia/Kolkata" }
 */
export default function SchedulePicker({ idPrefix = "sp", value, onChange, displayZone = "Asia/Kolkata", zones = COMMON_TIMEZONES }) {
  const [date = "", time = ""] = (value.local || "").split("T");
  const set = (patch) => onChange({ ...value, ...patch });
  const setDate = (d) => set({ local: `${d}T${time || "09:00"}` });
  const setTime = (t) => set({ local: `${date}T${t}` });
  const utc = value.local && isValidTimezone(value.timezone) ? localToUtc(value.local, value.timezone) : null;
  const past = utc && utc.getTime() <= Date.now();
  const options = zones.includes(value.timezone) ? zones : [value.timezone, ...zones];
  return (
    <div className="stack">
      <div className="cbuild__grid cbuild__grid--3">
        <div><label className="form-field__label" htmlFor={`${idPrefix}-date`}>Date</label><input id={`${idPrefix}-date`} className="form-control" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div><label className="form-field__label" htmlFor={`${idPrefix}-time`}>Time</label><input id={`${idPrefix}-time`} className="form-control" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></div>
        <div><label className="form-field__label" htmlFor={`${idPrefix}-tz`}>Timezone</label><select id={`${idPrefix}-tz`} className="form-control" value={value.timezone} onChange={(e) => set({ timezone: e.target.value })}>{options.map((z) => <option key={z} value={z}>{z}</option>)}</select></div>
      </div>
      {value.local && !utc && <p className="form-field__error" role="alert">That date and time does not exist in this timezone (daylight-saving gap) or is incomplete.</p>}
      {past && <p className="form-field__error" role="alert">Choose a time in the future.</p>}
      {utc && !past && <p className="dtable__muted" role="status">Starts {formatInZone(utc, value.timezone)} = {formatInZone(utc, "UTC")}{value.timezone !== displayZone ? ` = ${formatInZone(utc, displayZone)}` : ""}</p>}
    </div>
  );
}

/** true when the picker value is a usable future time */
export const scheduleIsValid = (value) => {
  const utc = value.local && isValidTimezone(value.timezone) ? localToUtc(value.local, value.timezone) : null;
  return Boolean(utc && utc.getTime() > Date.now());
};
