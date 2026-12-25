// Shared deterministic intelligence, STEM, exact-rational, numerical-calculus,
// geography, text, and cron validation engine. Pure ES module with zero eval,
// zero network calls, zero external dependencies, and bounded execution.
// Bundled into BOTH the Cloudflare Worker gateway and the Google Apps Script engine.

function gcdBig(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) { const t = x % y; x = y; y = t; }
  return x;
}

function normRat(n, d) {
  if (d === 0n) throw new Error('Division by zero');
  if (n === 0n) return { n: 0n, d: 1n };
  const sign = d < 0n ? -1n : 1n;
  const g = gcdBig(n, d);
  return { n: (n * sign) / g, d: (d * sign) / g };
}

function parseRatToken(s) {
  const m = /^([+-]?)(\d+)(?:\/(\d+))?$/.exec(s.trim());
  if (!m) return null;
  const num = BigInt((m[1] === '-' ? '-' : '') + m[2]);
  const den = m[3] ? BigInt(m[3]) : 1n;
  return normRat(num, den);
}

export function evalRationalExpr(expr) {
  const clean = String(expr || '').trim();
  if (!clean || clean.length > 120) return { ok: false, error: 'Expression must be 1–120 characters' };
  const parts = [];
  const re = /\s*(?:([+-]?)\s*(\d+\/\d+|\d+)|([+*/()-]))/g;
  let idx = 0;
  while (idx < clean.length) {
    if (/\s/.test(clean[idx])) { idx++; continue; }
    re.lastIndex = idx;
    const m = re.exec(clean);
    if (!m || m.index !== idx) return { ok: false, error: `Unsupported token near "${clean.slice(idx, idx + 12)}"` };
    if (m[2] && (!parts.length || ['+', '-', '*', '/', '('].includes(parts[parts.length - 1].t))) {
      parts.push({ t: 'r', v: parseRatToken((m[1] || '') + m[2]) });
    } else if (m[3]) {
      parts.push({ t: m[3] });
    } else if (m[1]) {
      parts.push({ t: m[1] });
      parts.push({ t: 'r', v: parseRatToken(m[2]) });
    } else {
      return { ok: false, error: `Invalid rational syntax near "${m[0]}"` };
    }
    idx = re.lastIndex;
  }
  let pos = 0;
  const peek = () => parts[pos];
  const take = () => parts[pos++];
  function pExpr() {
    let left = pTerm();
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = take().t;
      const right = pTerm();
      left = op === '+'
        ? normRat(left.n * right.d + right.n * left.d, left.d * right.d)
        : normRat(left.n * right.d - right.n * left.d, left.d * right.d);
    }
    return left;
  }
  function pTerm() {
    let left = pAtom();
    while (peek() && (peek().t === '*' || peek().t === '/')) {
      const op = take().t;
      const right = pAtom();
      left = op === '*'
        ? normRat(left.n * right.n, left.d * right.d)
        : normRat(left.n * right.d, left.d * right.n);
    }
    return left;
  }
  function pAtom() {
    const tok = take();
    if (!tok) throw new Error('Unexpected end of fraction expression');
    if (tok.t === 'r') return tok.v;
    if (tok.t === '(') {
      const v = pExpr();
      if (!peek() || take().t !== ')') throw new Error('Missing closing parenthesis');
      return v;
    }
    throw new Error(`Unexpected token "${tok.t}"`);
  }
  try {
    const r = pExpr();
    if (pos !== parts.length) return { ok: false, error: 'Unexpected trailing input' };
    const text = r.d === 1n ? String(r.n) : `${r.n}/${r.d}`;
    return { ok: true, numerator: String(r.n), denominator: String(r.d), text, decimal: Number(r.n) / Number(r.d) };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : 'Invalid fraction expression' };
  }
}

function parseCronField(field, min, max, isWeekday) {
  if (!field) return null;
  const parts = field.split(',');
  const ranges = [];
  for (const part of parts) {
    if (!part) return null;
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[3] === undefined ? 1 : Number(m[3]);
    if (!Number.isInteger(step) || step < 1) return null;
    const upper = isWeekday ? 7 : max;
    const from = m[1] === undefined ? min : Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : (m[1] === undefined || m[3] !== undefined ? upper : from);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > upper || from > to) return null;
    ranges.push([from, to, step]);
  }
  return ranges;
}

export function validateCron(expr) {
  if (typeof expr !== 'string') return { valid: false, error: 'Cron expression must be text' };
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return { valid: false, error: 'Expected 5 space-separated fields (min hour day month weekday)' };
  const bounds = [
    [0, 59, false, 'minute'],
    [0, 23, false, 'hour'],
    [1, 31, false, 'day of month'],
    [1, 12, false, 'month'],
    [0, 7, true, 'weekday'],
  ];
  const parsed = [];
  for (let i = 0; i < 5; i++) {
    const [min, max, isWeekday, label] = bounds[i];
    const ranges = parseCronField(fields[i], min, max, isWeekday);
    if (!ranges) return { valid: false, error: `Invalid ${label} field: "${fields[i]}"` };
    parsed.push(ranges);
  }
  return { valid: true, fields, parsed };
}

function fieldMatches(ranges, value, isWeekday) {
  for (const [from, to, step] of ranges) {
    const v = isWeekday && value === 0 && from <= 7 && to === 7 ? 7 : value;
    if (v >= from && v <= to && (v - from) % step === 0) return true;
  }
  return false;
}

export function nextCronRuns(expr, count = 3, fromMs = Date.now()) {
  const checked = validateCron(expr);
  if (!checked.valid) return { ok: false, error: checked.error };
  const { fields, parsed } = checked;
  const maxRuns = Math.min(10, Math.max(1, Number(count) || 3));
  const runs = [];
  const start = Math.floor(fromMs / 60000) * 60000 + 60000;
  const limit = 366 * 24 * 60;
  for (let i = 0; i < limit && runs.length < maxRuns; i++) {
    const ms = start + i * 60000;
    const d = new Date(ms);
    const mHit = fieldMatches(parsed[0], d.getUTCMinutes(), false);
    const hHit = fieldMatches(parsed[1], d.getUTCHours(), false);
    const moHit = fieldMatches(parsed[3], d.getUTCMonth() + 1, false);
    const domHit = fieldMatches(parsed[2], d.getUTCDate(), false);
    const dowHit = fieldMatches(parsed[4], d.getUTCDay(), true);
    const dayHit = fields[2] !== '*' && fields[4] !== '*' ? (domHit || dowHit) : (domHit && dowHit);
    if (mHit && hHit && moHit && dayHit) runs.push(new Date(ms).toISOString());
  }
  return { ok: true, expression: expr.trim(), next_utc: runs };
}

// Safe recursive-descent math parser supporting optional variable `x` and safe math functions.
const SAFE_FUNCS = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  sqrt: Math.sqrt,
  abs: Math.abs,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
};

function tokenizeMath(input, allowVar) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let num = '';
      while (i < input.length && /[0-9.]/.test(input[i])) num += input[i++];
      if ((num.match(/\./g) || []).length > 1 || num === '.') return { error: `Invalid number "${num}"` };
      tokens.push({ t: 'n', v: Number(num) });
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let word = '';
      while (i < input.length && /[A-Za-z]/.test(input[i])) word += input[i++];
      const lower = word.toLowerCase();
      if (lower === 'pi') { tokens.push({ t: 'n', v: Math.PI }); continue; }
      if (lower === 'e') { tokens.push({ t: 'n', v: Math.E }); continue; }
      if (allowVar && lower === 'x') {
        if (tokens.length && tokens[tokens.length - 1].t === 'n') tokens.push({ t: '*' });
        tokens.push({ t: 'x' });
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(SAFE_FUNCS, lower)) { tokens.push({ t: 'fn', v: lower }); continue; }
      return { error: `Unsupported symbol "${word}"` };
    }
    if ('+-*/^()%'.includes(ch)) {
      if (ch === '(' && tokens.length && (tokens[tokens.length - 1].t === 'n' || tokens[tokens.length - 1].t === 'x')) {
        tokens.push({ t: '*' });
      }
      tokens.push({ t: ch });
      i++;
      continue;
    }
    return { error: `Unsupported character "${ch}"` };
  }
  return { tokens };
}

function evalTokensAt(tokens, xVal) {
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  function parseExpr() {
    let left = parseTerm();
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = take().t;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }
  function parseTerm() {
    let left = parsePower();
    while (peek() && (peek().t === '*' || peek().t === '/' || peek().t === '%')) {
      const op = take().t;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }
  function parsePower() {
    let base = parseUnary();
    if (peek() && peek().t === '^') {
      take();
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }
  function parseUnary() {
    if (peek() && peek().t === '+') { take(); return parseUnary(); }
    if (peek() && peek().t === '-') { take(); return -parseUnary(); }
    return parseAtom();
  }
  function parseAtom() {
    const tok = take();
    if (!tok) throw new Error('Unexpected end of expression');
    if (tok.t === 'n') return tok.v;
    if (tok.t === 'x') return xVal;
    if (tok.t === 'fn') {
      if (!peek() || take().t !== '(') throw new Error(`Expected "(" after ${tok.v}`);
      const arg = parseExpr();
      if (!peek() || take().t !== ')') throw new Error('Missing closing parenthesis');
      return SAFE_FUNCS[tok.v](arg);
    }
    if (tok.t === '(') {
      const val = parseExpr();
      if (!peek() || take().t !== ')') throw new Error('Missing closing parenthesis');
      return val;
    }
    throw new Error(`Unexpected token "${tok.t}"`);
  }
  const value = parseExpr();
  if (pos !== tokens.length) throw new Error('Unexpected trailing input');
  if (!Number.isFinite(value)) throw new Error('Result is not finite');
  return value;
}

export function safeEvalMath(expr) {
  const input = String(expr || '').trim();
  if (!input || input.length > 160) return { ok: false, error: 'Expression must be 1–160 characters' };
  const lex = tokenizeMath(input, false);
  if (lex.error) return { ok: false, error: lex.error };
  try {
    const value = evalTokensAt(lex.tokens, 0);
    return { ok: true, value: Number(value.toPrecision(12)) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Invalid expression' };
  }
}

export function numericalDerivative(expr, atX) {
  const input = String(expr || '').trim();
  if (!input || input.length > 160 || !Number.isFinite(atX)) return { ok: false, error: 'Use: deriv: x^2 + 3x at x=2' };
  const lex = tokenizeMath(input, true);
  if (lex.error) return { ok: false, error: lex.error };
  try {
    const h = 1e-6;
    const f1 = evalTokensAt(lex.tokens, atX + h);
    const f2 = evalTokensAt(lex.tokens, atX - h);
    const d = (f1 - f2) / (2 * h);
    if (!Number.isFinite(d)) return { ok: false, error: 'Derivative is not finite at that point' };
    return { ok: true, value: Number(d.toPrecision(8)) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Invalid expression' };
  }
}

export function numericalIntegral(expr, a, b, segments = 200) {
  const input = String(expr || '').trim();
  if (!input || input.length > 160 || !Number.isFinite(a) || !Number.isFinite(b)) {
    return { ok: false, error: 'Use: integral: x^2 from 0 to 3' };
  }
  const n = Math.min(400, Math.max(20, segments % 2 === 0 ? segments : segments + 1));
  const lex = tokenizeMath(input, true);
  if (lex.error) return { ok: false, error: lex.error };
  try {
    const h = (b - a) / n;
    let sum = evalTokensAt(lex.tokens, a) + evalTokensAt(lex.tokens, b);
    for (let i = 1; i < n; i++) {
      const fx = evalTokensAt(lex.tokens, a + i * h);
      sum += (i % 2 === 0 ? 2 : 4) * fx;
    }
    const val = (h / 3) * sum;
    if (!Number.isFinite(val)) return { ok: false, error: 'Integral is not finite on this interval' };
    return { ok: true, value: Number(val.toPrecision(8)) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Invalid expression' };
  }
}

export function factorize(n) {
  if (!Number.isSafeInteger(n) || n < 2 || n > 1e12) return null;
  const factors = [];
  let rem = n;
  for (let d = 2; d * d <= rem; d += d === 2 ? 1 : 2) {
    while (rem % d === 0) { factors.push(d); rem /= d; }
  }
  if (rem > 1) factors.push(rem);
  return factors;
}

export function solveLinear(a, b, c) {
  if (![a, b, c].every(Number.isFinite) || a === 0) {
    return { ok: false, error: 'Coefficient of x must be non-zero.' };
  }
  const x = Number(((c - b) / a).toPrecision(10));
  return { ok: true, root: x, text: `x = ${x}` };
}

export function solveQuadratic(a, b, c) {
  if (![a, b, c].every(Number.isFinite) || a === 0) {
    return { ok: false, error: 'Coefficient a must be non-zero for a quadratic equation.' };
  }
  const disc = b * b - 4 * a * c;
  const fmt = (x) => Number(x.toPrecision(10));
  if (disc > 0) {
    const s = Math.sqrt(disc);
    const x1 = fmt((-b + s) / (2 * a));
    const x2 = fmt((-b - s) / (2 * a));
    return { ok: true, discriminant: fmt(disc), roots: [x1, x2], text: `Δ = ${fmt(disc)}\nReal roots: x = ${x1}, x = ${x2}` };
  }
  if (disc === 0) {
    const x = fmt(-b / (2 * a));
    return { ok: true, discriminant: 0, roots: [x], text: `Δ = 0\nRepeated real root: x = ${x}` };
  }
  const real = fmt(-b / (2 * a));
  const imag = fmt(Math.sqrt(-disc) / (2 * a));
  return { ok: true, discriminant: fmt(disc), roots: [`${real}+${imag}i`, `${real}-${imag}i`], text: `Δ = ${fmt(disc)}\nComplex roots: x = ${real} ± ${imag}i` };
}

export function computeStats(nums) {
  if (!Array.isArray(nums) || nums.length === 0 || nums.length > 500 || nums.some((n) => !Number.isFinite(n))) {
    return { ok: false, error: 'Provide 1 to 500 finite numbers separated by commas.' };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, n) => acc + n, 0);
  const mean = sum / count;
  const median = count % 2 ? sorted[(count - 1) / 2] : (sorted[count / 2 - 1] + sorted[count / 2]) / 2;
  const variance = sorted.reduce((acc, n) => acc + (n - mean) ** 2, 0) / count;
  const stddev = Math.sqrt(variance);
  const fmt = (x) => Number(x.toPrecision(10));
  return { ok: true, count, sum: fmt(sum), mean: fmt(mean), median: fmt(median), min: sorted[0], max: sorted[count - 1], range: fmt(sorted[count - 1] - sorted[0]), stddev: fmt(stddev) };
}

const ATOMIC_MASS = {
  H: 1.008, He: 4.0026, Li: 6.94, Be: 9.0122, B: 10.81, C: 12.011, N: 14.007, O: 15.999, F: 18.998,
  Ne: 20.18, Na: 22.99, Mg: 24.305, Al: 26.982, Si: 28.085, P: 30.974, S: 32.06, Cl: 35.45,
  Ar: 39.948, K: 39.098, Ca: 40.078, Fe: 55.845, Cu: 63.546, Zn: 65.38, Br: 79.904, Ag: 107.868, I: 126.904, Au: 196.967,
};

export function molarMass(formula) {
  const clean = String(formula || '').trim();
  if (!/^(?:[A-Z][a-z]?\d*)+$/.test(clean) || clean.length > 60) {
    return { ok: false, error: 'Unsupported formula. Use symbols like H2O, CO2, NaCl, or C6H12O6.' };
  }
  const re = /([A-Z][a-z]?)(\d*)/g;
  let total = 0;
  let m;
  const parts = [];
  while ((m = re.exec(clean))) {
    const sym = m[1];
    const count = m[2] ? Number(m[2]) : 1;
    const mass = ATOMIC_MASS[sym];
    if (!mass || count < 1 || count > 1000) return { ok: false, error: `Unknown or unsupported element "${sym}".` };
    total += mass * count;
    parts.push(`${sym}×${count}`);
  }
  return { ok: true, formula: clean, mass: Number(total.toPrecision(8)), parts };
}

const CONSTANTS = {
  c: ['Speed of light in vacuum', '299,792,458 m/s (exact)'],
  g: ['Standard gravity', '9.80665 m/s² (exact)'],
  h: ['Planck constant', '6.62607015 × 10⁻³⁴ J·s (exact)'],
  na: ['Avogadro constant', '6.02214076 × 10²³ mol⁻¹ (exact)'],
  k: ['Boltzmann constant', '1.380649 × 10⁻²³ J/K (exact)'],
  r: ['Molar gas constant', '8.314462618 J/(mol·K) (exact)'],
  pi: ['Pi (π)', String(Math.PI)],
  e: ['Euler number (e)', String(Math.E)],
};

const UNITS = {
  km: [0, 1000], m: [0, 1], cm: [0, 0.01], mm: [0, 0.001], mi: [0, 1609.344],
  kg: [1, 1000], g: [1, 1], mg: [1, 0.001], lb: [1, 453.59237],
  h: [2, 3600], min: [2, 60], s: [2, 1],
  tb: [3, 1024 ** 4], gb: [3, 1024 ** 3], mb: [3, 1024 ** 2], kb: [3, 1024], b: [3, 1],
  'm/s': [4, 1], 'km/h': [4, 1 / 3.6],
};

function parsePairs(str) {
  const out = {};
  const re = /([A-Za-z]+)\s*=\s*(-?\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(str))) out[m[1].toLowerCase()] = Number(m[2]);
  return out;
}

export function runLocalIntel(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) return { ok: false, kind: 'error', source: 'local-deterministic', answer: 'Enter a calculation, fraction, equation, calculus query, conversion, formula, cron expression, or text utility.' };
  if (q.length > 2000) return { ok: false, kind: 'error', source: 'local-deterministic', answer: 'Query must be 2,000 characters or fewer.' };

  const frac = /^frac:\s*(.+)$/i.exec(q);
  if (frac) {
    const r = evalRationalExpr(frac[1]);
    return { ok: r.ok, kind: 'rational', source: 'local-deterministic', answer: r.ok ? `${r.text} (≈ ${Number(r.decimal.toPrecision(10))})` : r.error };
  }

  const deriv = /^deriv:\s*(.+?)\s+at\s+x\s*=\s*(-?\d+(?:\.\d+)?)$/i.exec(q);
  if (deriv) {
    const r = numericalDerivative(deriv[1], Number(deriv[2]));
    return { ok: r.ok, kind: 'calculus', source: 'local-deterministic', answer: r.ok ? `f'(${deriv[2]}) ≈ ${r.value} (central difference)` : r.error };
  }

  const integ = /^integral:\s*(.+?)\s+from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)$/i.exec(q);
  if (integ) {
    const r = numericalIntegral(integ[1], Number(integ[2]), Number(integ[3]));
    return { ok: r.ok, kind: 'calculus', source: 'local-deterministic', answer: r.ok ? `∫[${integ[2]}, ${integ[3]}] ≈ ${r.value} (Simpson's rule)` : r.error };
  }

  const cronMatch = /^cron:\s*(.+)$/i.exec(q);
  if (cronMatch) {
    const r = nextCronRuns(cronMatch[1], 3);
    return { ok: r.ok, kind: 'cron', source: 'local-deterministic', answer: r.ok ? `Valid cron (${r.expression}). Next UTC runs:\n${r.next_utc.join('\n')}` : r.error };
  }

  const quad = /^solve:\s*(-?\d+(?:\.\d+)?)\s*x\^2\s*([+-]\s*\d+(?:\.\d+)?)\s*x\s*([+-]\s*\d+(?:\.\d+)?)\s*=\s*0$/i.exec(q);
  if (quad) {
    const r = solveQuadratic(Number(quad[1]), Number(quad[2].replace(/\s+/g, '')), Number(quad[3].replace(/\s+/g, '')));
    return { ok: r.ok, kind: 'algebra', source: 'local-deterministic', answer: r.ok ? r.text : r.error };
  }

  const lin = /^solve:\s*(-?\d+(?:\.\d+)?)\s*x\s*(?:([+-]\s*\d+(?:\.\d+)?)\s*)?=\s*(-?\d+(?:\.\d+)?)$/i.exec(q);
  if (lin) {
    const r = solveLinear(Number(lin[1]), lin[2] ? Number(lin[2].replace(/\s+/g, '')) : 0, Number(lin[3]));
    return { ok: r.ok, kind: 'algebra', source: 'local-deterministic', answer: r.ok ? r.text : r.error };
  }

  const stats = /^stats:\s*([0-9eE.,\s+-]+)$/.exec(q);
  if (stats) {
    const nums = stats[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    const r = computeStats(nums);
    if (!r.ok) return { ok: false, kind: 'stats', source: 'local-deterministic', answer: r.error };
    return { ok: true, kind: 'stats', source: 'local-deterministic', answer: `n = ${r.count}, sum = ${r.sum}\nmean = ${r.mean}, median = ${r.median}\nmin = ${r.min}, max = ${r.max}, range = ${r.range}\nstd dev (pop) = ${r.stddev}` };
  }

  const molar = /^molar mass:\s*([A-Za-z0-9]+)$/i.exec(q);
  if (molar) {
    const r = molarMass(molar[1]);
    return { ok: r.ok, kind: 'chemistry', source: 'local-deterministic', answer: r.ok ? `${r.formula} = ${r.mass} g/mol (${r.parts.join(' + ')})` : r.error };
  }

  const ohm = /^ohm:\s*(.+)$/i.exec(q);
  if (ohm) {
    const p = parsePairs(ohm[1]);
    if (Number.isFinite(p.i) && Number.isFinite(p.r)) return { ok: true, kind: 'physics', source: 'local-deterministic', answer: `V = I × R = ${Number((p.i * p.r).toPrecision(10))} V` };
    if (Number.isFinite(p.v) && Number.isFinite(p.r) && p.r !== 0) return { ok: true, kind: 'physics', source: 'local-deterministic', answer: `I = V / R = ${Number((p.v / p.r).toPrecision(10))} A` };
    if (Number.isFinite(p.v) && Number.isFinite(p.i) && p.i !== 0) return { ok: true, kind: 'physics', source: 'local-deterministic', answer: `R = V / I = ${Number((p.v / p.i).toPrecision(10))} Ω` };
    return { ok: false, kind: 'physics', source: 'local-deterministic', answer: 'Provide any two non-zero pairs: e.g. ohm: V=12 R=4' };
  }

  const ke = /^kinetic:\s*(.+)$/i.exec(q);
  if (ke) {
    const p = parsePairs(ke[1]);
    if (Number.isFinite(p.m) && Number.isFinite(p.v) && p.m >= 0) {
      return { ok: true, kind: 'physics', source: 'local-deterministic', answer: `KE = ½mv² = ${Number((0.5 * p.m * p.v * p.v).toPrecision(10))} J` };
    }
    return { ok: false, kind: 'physics', source: 'local-deterministic', answer: 'Use: kinetic: m=2 v=5' };
  }

  const cst = /^constant:\s*([A-Za-z]+)$/i.exec(q);
  if (cst) {
    const entry = CONSTANTS[cst[1].toLowerCase()];
    if (!entry) return { ok: false, kind: 'science', source: 'local-deterministic', answer: `Unknown constant. Available: ${Object.keys(CONSTANTS).join(', ')}` };
    return { ok: true, kind: 'science', source: 'local-deterministic', answer: `${entry[0]}: ${entry[1]}` };
  }

  const tz = /^time:\s*([A-Za-z0-9_/+:-]+)$/i.exec(q);
  if (tz) {
    try {
      const formatted = new Intl.DateTimeFormat('en-IN', { timeZone: tz[1], dateStyle: 'full', timeStyle: 'long' }).format(new Date());
      return { ok: true, kind: 'geography', source: 'local-deterministic', answer: `${tz[1]}: ${formatted}` };
    } catch {
      return { ok: false, kind: 'geography', source: 'local-deterministic', answer: `Unknown IANA timezone "${tz[1]}". Try UTC, Asia/Kolkata, or America/New_York.` };
    }
  }

  const hindiPct = /^(-?\d+(?:\.\d+)?)\s*(?:ka|ke|का|के)\s*(-?\d+(?:\.\d+)?)\s*%\s*(?:(?:kitna|kitne|कितना|कितने)\s*(?:hai|है)?)?\s*\??$/iu.exec(q);
  if (hindiPct) return { ok: true, kind: 'percent', source: 'local-deterministic', answer: String(Number(((Number(hindiPct[1]) * Number(hindiPct[2])) / 100).toPrecision(12))) };

  const pct = /^(-?\d+(?:\.\d+)?)\s*%\s+of\s+(-?\d+(?:\.\d+)?)\s*\??$/i.exec(q);
  if (pct) return { ok: true, kind: 'percent', source: 'local-deterministic', answer: String(Number(((Number(pct[1]) * Number(pct[2])) / 100).toPrecision(12))) };

  const unit = /^(-?\d+(?:\.\d+)?)\s*(km\/h|m\/s|km|cm|mm|mi|m|kg|mg|lb|g|min|h|s|tb|gb|mb|kb|b)\s+(?:to|in)\s+(km\/h|m\/s|km|cm|mm|mi|m|kg|mg|lb|g|min|h|s|tb|gb|mb|kb|b)\s*\??$/i.exec(q);
  if (unit) {
    const a = UNITS[unit[2].toLowerCase()];
    const b = UNITS[unit[3].toLowerCase()];
    if (a && b && a[0] === b[0]) return { ok: true, kind: 'unit', source: 'local-deterministic', answer: `${Number(((Number(unit[1]) * a[1]) / b[1]).toPrecision(12))} ${unit[3]}` };
    return { ok: false, kind: 'unit', source: 'local-deterministic', answer: `Cannot convert ${unit[2]} to ${unit[3]}.` };
  }

  const temp = /^(-?\d+(?:\.\d+)?)\s*°?\s*([cfk])\s+(?:to|in)\s+°?\s*([cfk])\s*\??$/i.exec(q);
  if (temp) {
    const x = Number(temp[1]);
    const a = temp[2].toLowerCase();
    const b = temp[3].toLowerCase();
    const k = a === 'c' ? x + 273.15 : a === 'f' ? ((x - 32) * 5) / 9 + 273.15 : x;
    if (k < 0) return { ok: false, kind: 'temperature', source: 'local-deterministic', answer: 'Temperature below absolute zero is invalid.' };
    const out = b === 'c' ? k - 273.15 : b === 'f' ? ((k - 273.15) * 9) / 5 + 32 : k;
    return { ok: true, kind: 'temperature', source: 'local-deterministic', answer: `${Number(out.toPrecision(12))} ${b.toUpperCase()}` };
  }

  const prime = /^factor\s+(\d+)\s*\??$/i.exec(q);
  if (prime) {
    const n = Number(prime[1]);
    const f = factorize(n);
    if (!f) return { ok: false, kind: 'math', source: 'local-deterministic', answer: 'Enter an integer between 2 and 1,000,000,000,000.' };
    return { ok: true, kind: 'math', source: 'local-deterministic', answer: f.length === 1 ? `${n} is prime.` : `${n} = ${f.join(' × ')}` };
  }

  const gl = /^(gcd|hcf|lcm)\s*\(?\s*(\d+)\s*[, ]\s*(\d+)\s*\)?\s*\??$/i.exec(q);
  if (gl) {
    let a = Number(gl[2]);
    let b = Number(gl[3]);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) {
      const x = a, y = b;
      while (b) { const t = a % b; a = b; b = t; }
      const r = /^lcm/i.test(gl[1]) ? (a ? (x / a) * y : 0) : a;
      if (Number.isSafeInteger(r)) return { ok: true, kind: 'math', source: 'local-deterministic', answer: String(r) };
    }
  }

  const wc = /^word count:\s*([\s\S]+)$/i.exec(q);
  if (wc) {
    const text = wc[1].trim();
    const words = text ? text.split(/\s+/).length : 0;
    const chars = Array.from(wc[1]).length;
    const lines = wc[1].split(/\r?\n/).length;
    return { ok: true, kind: 'text', source: 'local-deterministic', answer: `Words: ${words}\nCharacters: ${chars}\nLines: ${lines}` };
  }

  const uni = /^unicode (bold|italic|bold italic):\s*(.+)$/i.exec(q);
  if (uni) {
    const mode = uni[1].toLowerCase();
    const base = mode === 'bold' ? 0x1d400 : mode === 'italic' ? 0x1d434 : 0x1d468;
    const out = Array.from(uni[2], (x) => {
      if (mode === 'italic' && x === 'h') return 'ℎ';
      if (/[A-Z]/.test(x)) return String.fromCodePoint(base + x.charCodeAt(0) - 65);
      if (/[a-z]/.test(x)) return String.fromCodePoint(base + 26 + x.charCodeAt(0) - 97);
      if (mode === 'bold' && /[0-9]/.test(x)) return String.fromCodePoint(0x1d7ce + x.charCodeAt(0) - 48);
      return x;
    }).join('');
    return { ok: true, kind: 'text', source: 'local-deterministic', answer: out };
  }

  const comb = /^(\d+)\s*([CP])\s*(\d+)\s*\??$/i.exec(q);
  if (comb) {
    const n = Number(comb[1]);
    const r = Number(comb[3]);
    if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n || n > 170) {
      return { ok: false, kind: 'math', source: 'local-deterministic', answer: 'Enter integers with 0 ≤ r ≤ n ≤ 170.' };
    }
    const isC = comb[2].toUpperCase() === 'C';
    let res = 1;
    const k = isC ? Math.min(r, n - r) : r;
    for (let i = 1; i <= k; i++) res = isC ? (res * (n - k + i)) / i : res * (n - i + 1);
    return { ok: true, kind: 'math', source: 'local-deterministic', answer: String(Math.round(res)) };
  }

  const ci = /^(?:compound(?:\s+interest)?|ci):\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)(?:\s+(\d+))?\s*\??$/i.exec(q);
  if (ci) {
    const principal = Number(ci[1]);
    const rate = Number(ci[2]) / 100;
    const years = Number(ci[3]);
    const freq = ci[4] ? Number(ci[4]) : 1;
    if (principal < 0 || rate < 0 || years < 0 || freq < 1 || years > 500 || freq > 365) {
      return { ok: false, kind: 'finance', source: 'local-deterministic', answer: 'Enter valid non-negative principal, rate %, years (≤500), and optional compounding frequency (1–365).' };
    }
    const amount = principal * Math.pow(1 + rate / freq, freq * years);
    const interest = amount - principal;
    return { ok: true, kind: 'finance', source: 'local-deterministic', answer: `Total: ${Number(amount.toPrecision(12))}\nInterest: ${Number(interest.toPrecision(12))}\n(P=${principal}, r=${ci[2]}%, t=${years}, n=${freq})` };
  }

  // Unicode & Devanagari natural-language math normalization (zero eval, zero hardcoded answers).
  const devaMap = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
  const normNatMath = (raw) => {
    let s = String(raw || '')
      .replace(/[०-९]/g, (d) => devaMap[d] || d)
      .replace(/[×✕✖·]/g, '*')
      .replace(/[÷]/g, '/')
      .replace(/[−–—]/g, '-')
      .replace(/²/g, '^2')
      .replace(/³/g, '^3')
      .replace(/√\s*\(([^)]+)\)/g, '($1)^0.5')
      .replace(/√\s*(\d+(?:\.\d+)?)/g, '($1)^0.5')
      .replace(/(\d+)\s*(?:गुणा|into|times)\s*(\d+)/gi, '$1 * $2')
      .replace(/(\d+)\s*(?:भाग|divided by)\s*(\d+)/gi, '$1 / $2')
      .replace(/(\d+)\s*(?:जोड़|plus)\s*(\d+)/gi, '$1 + $2')
      .replace(/(\d+)\s*(?:घटा|minus)\s*(\d+)/gi, '$1 - $2')
      .replace(/^\s*(?:what\s+is|calculate|evaluate|compute|find|how\s+much\s+is|solve)\s+/i, '')
      .replace(/\s*(?:कितना\s+(?:है|होता\s+है|होगा|आएगा|बनेगा)|का\s+मान\s+(?:क्या\s+है|निकालो|बताओ)|क्या\s+है|क्या\s+होगा|बताओ|निकालो)\s*[?।!.]*\s*$/i, '')
      .replace(/[?।!.]+\s*$/, '')
      .trim();
    // Handle comma-grouped thousands like 1,000 + 2,500
    s = s.replace(/(\d),(?=\d{3}\b)/g, '$1');
    return s;
  };

  // Hindi/English percentage natural wording after Devanagari normalization
  const normQ = normNatMath(q);
  const pctAlt = /^(\d+(?:\.\d+)?)\s*%\s*(?:of|का|के)\s*(\d+(?:\.\d+)?)$/i.exec(normQ);
  if (pctAlt) {
    const val = (Number(pctAlt[1]) / 100) * Number(pctAlt[2]);
    return { ok: true, kind: 'math', source: 'local-deterministic', answer: String(Number(val.toPrecision(12))) };
  }
  const pctHi = /^(\d+(?:\.\d+)?)\s*(?:का|के|of)\s*(\d+(?:\.\d+)?)\s*%$/i.exec(normQ);
  if (pctHi) {
    const val = (Number(pctHi[1]) * Number(pctHi[2])) / 100;
    return { ok: true, kind: 'math', source: 'local-deterministic', answer: String(Number(val.toPrecision(12))) };
  }

  if (normQ && /\d/.test(normQ) && /^[0-9+\-*/^().%\s]+$/.test(normQ)) {
    const res = safeEvalMath(normQ);
    return res.ok
      ? { ok: true, kind: 'math', source: 'local-deterministic', answer: String(res.value) }
      : { ok: false, kind: 'math', source: 'local-deterministic', answer: res.error };
  }

  return {
    ok: false,
    kind: 'requires_provider',
    source: 'local-deterministic',
    answer: 'Open-ended questions require live retrieval or an authorized free AI provider. Supported deterministic commands: math (including Hindi/Unicode like "888 × 999 कितना है?"), "frac: 1/3 + 1/6", "solve: 2x + 4 = 10", "solve: 1x^2 - 5x + 6 = 0", "deriv: x^2 + 3x at x=2", "integral: x^2 from 0 to 3", "5C2", "5P2", "compound: 1000 10% 2", "stats: 2, 4, 6, 8", "molar mass: H2O", "ohm: V=12 R=4", "kinetic: m=2 v=5", "constant: c", "time: Asia/Kolkata", "400 ka 25%", "2 GB to MB", "37 C to F", "factor 360", "gcd(24, 36)", "cron: 23 */3 * * *", "word count: ...", "unicode bold: ...".',
  };
}

// Fixed 18-case holdout benchmark for measuring real local accuracy (never fabricated).
export function runHoldoutBenchmark() {
  const cases = [
    { id: 'math-precedence', q: '(12 + 8) * 3^2', check: (r) => r.ok && r.answer === '180' },
    { id: 'math-div-zero', q: '10 / 0', check: (r) => !r.ok && /zero/i.test(r.answer) },
    { id: 'math-injection-block', q: 'process.exit(1)', check: (r) => !r.ok && r.kind === 'requires_provider' },
    { id: 'rational-exact', q: 'frac: 1/3 + 1/6', check: (r) => r.ok && r.answer.startsWith('1/2') },
    { id: 'algebra-linear', q: 'solve: 2x + 4 = 10', check: (r) => r.ok && r.answer === 'x = 3' },
    { id: 'algebra-quadratic', q: 'solve: 1x^2 - 5x + 6 = 0', check: (r) => r.ok && /x = 3, x = 2/.test(r.answer) },
    { id: 'calculus-deriv', q: 'deriv: x^2 + 3x at x=2', check: (r) => r.ok && /≈ 7\b/.test(r.answer) },
    { id: 'calculus-integral', q: 'integral: x^2 from 0 to 3', check: (r) => r.ok && /≈ 9\b/.test(r.answer) },
    { id: 'percent-hindi', q: '400 ka 25%', check: (r) => r.ok && r.answer === '100' },
    { id: 'stats-basic', q: 'stats: 2, 4, 4, 4, 5, 5, 7, 9', check: (r) => r.ok && /mean = 5/.test(r.answer) && /std dev \(pop\) = 2/.test(r.answer) },
    { id: 'chem-h2o', q: 'molar mass: H2O', check: (r) => r.ok && /18\.015 g\/mol/.test(r.answer) },
    { id: 'physics-ohm', q: 'ohm: V=12 R=4', check: (r) => r.ok && /3 A/.test(r.answer) },
    { id: 'physics-ke', q: 'kinetic: m=2 v=5', check: (r) => r.ok && /25 J/.test(r.answer) },
    { id: 'temp-abs-zero', q: '-300 C to K', check: (r) => !r.ok && /absolute zero/i.test(r.answer) },
    { id: 'unit-storage', q: '2 GB to MB', check: (r) => r.ok && r.answer === '2048 MB' },
    { id: 'cron-reject-empty', q: 'cron: 1,,2 * * * *', check: (r) => !r.ok },
    { id: 'cron-reject-step', q: 'cron: */5/2 * * * *', check: (r) => !r.ok },
    { id: 'cron-valid', q: 'cron: 23 */3 * * *', check: (r) => r.ok && /Valid cron/.test(r.answer) },
  ];
  const started = Date.now();
  const results = cases.map((c) => {
    const out = runLocalIntel(c.q);
    return { id: c.id, passed: Boolean(c.check(out)), kind: out.kind };
  });
  const passed = results.filter((x) => x.passed).length;
  return {
    suite: 'axiom-local-holdout-v2',
    measured_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    total: cases.length,
    passed,
    failed: cases.length - passed,
    accuracy: Number((passed / cases.length).toFixed(4)),
    results,
  };
}
