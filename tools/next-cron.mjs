export function nextRun(expression, from) {
  // Parse cron expression into allowed sets and flags for '*' fields
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Invalid cron expression: must have 5 fields');
  const [minExp, hourExp, domExp, monExp, dowExp] = fields;

  const parseField = (exp, min, max, name) => {
    const isStar = exp === '*';
    if (isStar) return { set: null, isStar: true };
    const result = new Set();
    const parts = exp.split(',');
    for (const part of parts) {
      let rangePart = part;
      let step = 1;
      if (part.includes('/')) {
        const [range, stepStr] = part.split('/');
        rangePart = range;
        step = Number(stepStr);
        if (!Number.isInteger(step) || step <= 0) throw new Error(`Invalid step in ${name}`);
      }
      let start, end;
      if (rangePart === '*') {
        start = min;
        end = max;
      } else if (rangePart.includes('-')) {
        const [s, e] = rangePart.split('-');
        start = Number(s);
        end = Number(e);
        if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error(`Invalid range in ${name}`);
      } else {
        start = end = Number(rangePart);
        if (!Number.isInteger(start)) throw new Error(`Invalid number in ${name}`);
      }
      if (start < min || end > max) throw new Error(`Out of bounds in ${name}`);
      for (let v = start; v <= end; v += step) {
        result.add(v);
      }
    }
    return { set: result, isStar: false };
  };

  const minute = parseField(minExp, 0, 59, 'minute');
  const hour = parseField(hourExp, 0, 23, 'hour');
  const dayOfMonth = parseField(domExp, 1, 31, 'day of month');
  const month = parseField(monExp, 1, 12, 'month');
  const dayOfWeekRaw = parseField(dowExp, 0, 7, 'day of week');
  // Normalize day of week: treat 7 as 0 (Sunday)
  let dayOfWeekSet = null;
  let dayOfWeekStar = dayOfWeekRaw.isStar;
  if (!dayOfWeekStar) {
    dayOfWeekSet = new Set();
    for (const v of dayOfWeekRaw.set) {
      const norm = v === 7 ? 0 : v;
      dayOfWeekSet.add(norm);
    }
  }

  const startDate = new Date(from);
  if (isNaN(startDate)) throw new Error('Invalid from date');

  const limit = new Date(startDate.getTime() + 5 * 365 * 24 * 60 * 60 * 1000);
  // start checking from the next minute
  let candidate = new Date(startDate.getTime() + 60 * 1000);
  candidate.setUTCSeconds(0, 0);

  while (candidate <= limit) {
    const m = candidate.getUTCMinutes();
    const h = candidate.getUTCHours();
    const dom = candidate.getUTCDate();
    const mon = candidate.getUTCMonth() + 1; // month is 0-indexed
    const dow = candidate.getUTCDay(); // 0 (Sun) - 6 (Sat)

    const minuteMatch = minute.isStar || minute.set.has(m);
    const hourMatch = hour.isStar || hour.set.has(h);
    const monthMatch = month.isStar || month.set.has(mon);
    const domMatch = dayOfMonth.isStar || dayOfMonth.set.has(dom);
    const dowMatch = dayOfWeekStar || dayOfWeekSet.has(dow);
    // Day matching rule: if both DOM and DOW are restricted (not *), a day matches when either matches.
    const dayMatch = (dayOfMonth.isStar && dayOfWeekStar) ||
      (!dayOfMonth.isStar && !dayOfWeekStar ? (domMatch || dowMatch) : (domMatch && dayOfWeekStar) || (dowMatch && dayOfMonth.isStar));

    if (minuteMatch && hourMatch && monthMatch && dayMatch) {
      return candidate.toISOString();
    }
    // Increment by one minute
    candidate = new Date(candidate.getTime() + 60 * 1000);
  }
  throw new Error('No matching time within five years');
}
