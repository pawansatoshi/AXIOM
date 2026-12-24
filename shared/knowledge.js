// AXIOM deterministic knowledge engine: routine questions answered exactly, with no AI and no network.
//   knowSolve(text) -> null when it is not sure, else
//                      { engine, title, answer, steps: [strings], unit, assumptions: [strings], source, license }
//   knowTopic(text) -> the subject of a "what is X" question (for an encyclopedia lookup), or null.
// Plain JavaScript: no imports, no dependencies, no regex lookbehind. Every top-level name starts with
// "know", because the engine joins its files into one scope. Questions over 300 characters are not read.
// It must never throw: anything it does not fully understand returns null.

const KNOW_MAX = 300;
const KNOW_SELF = 'Computed by AXIOM; no third-party content';
const KNOW_SRC = 'AXIOM deterministic engine';

function knowErr(message) { return new Error(message); }

// ---------- Exact rational numbers: [numerator, denominator] as BigInt, denominator > 0 ----------
const KNOW_0 = [0n, 1n];
const KNOW_1 = [1n, 1n];
function knowAbs(a) { return a < 0n ? -a : a; }
function knowGcd(a, b) { a = knowAbs(a); b = knowAbs(b); while (b) { const t = a % b; a = b; b = t; } return a; }
function knowBits(a) { a = knowAbs(a); return a === 0n ? 0 : a.toString(16).length * 4; }
function knowQ(n, d) {
  n = BigInt(n); d = d === undefined ? 1n : BigInt(d);
  if (d === 0n) throw knowErr('division by zero');
  if (d < 0n) { n = -n; d = -d; }
  const g = knowGcd(n, d);
  if (g > 1n) { n /= g; d /= g; }
  if (knowBits(n) > 30000 || knowBits(d) > 30000) throw knowErr('number too large');
  return [n, d];
}
function knowAdd(a, b) { return knowQ(a[0] * b[1] + b[0] * a[1], a[1] * b[1]); }
function knowSub(a, b) { return knowQ(a[0] * b[1] - b[0] * a[1], a[1] * b[1]); }
function knowMul(a, b) { return knowQ(a[0] * b[0], a[1] * b[1]); }
function knowDiv(a, b) { if (b[0] === 0n) throw knowErr('division by zero'); return knowQ(a[0] * b[1], a[1] * b[0]); }
function knowNeg(a) { return [-a[0], a[1]]; }
function knowCmp(a, b) { const x = a[0] * b[1] - b[0] * a[1]; return x < 0n ? -1 : x > 0n ? 1 : 0; }
function knowInt(a) { return a[1] === 1n; }
function knowPowQ(a, k) {
  if (k < 0) { if (a[0] === 0n) throw knowErr('division by zero'); a = a[0] < 0n ? [-a[1], -a[0]] : [a[1], a[0]]; k = -k; }
  if (Math.max(knowBits(a[0]), knowBits(a[1])) * k > 30000) throw knowErr('number too large');
  const e = BigInt(k);
  return [a[0] ** e, a[1] ** e];
}
function knowNum(q) {
  let n = q[0], d = q[1];
  const s = Math.max(knowBits(n), knowBits(d)) - 900;
  if (s > 0) { const k = BigInt(s); n >>= k; d >>= k; if (d === 0n) return n < 0n ? -Infinity : Infinity; }
  return Number(n) / Number(d);
}
function knowParseNum(s) {
  if (typeof s !== 'string' || s.length > 60) return null;
  s = s.replace(/,/g, '');
  const f = /^([+-]?\d{1,30})\/(\d{1,30})$/.exec(s);
  if (f) return f[2] === '0' ? null : knowQ(BigInt(f[1]), BigInt(f[2]));
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(s);
  if (!m || (m[2] + (m[3] || '')) === '') return null;
  const frac = m[3] || '';
  let n = BigInt((m[2] || '0') + frac), d = 10n ** BigInt(frac.length);
  const e = m[4] ? Number(m[4]) : 0;
  if (e > 0) n *= 10n ** BigInt(e); else if (e < 0) d *= 10n ** BigInt(-e);
  return knowQ(m[1] === '-' ? -n : n, d);
}
function knowFrac(q) { return q[1] === 1n ? q[0].toString() : q[0] + '/' + q[1]; }
function knowTerminating(q, places) {
  let d = q[1], two = 0, five = 0;
  while (d % 2n === 0n) { d /= 2n; two++; }
  while (d % 5n === 0n) { d /= 5n; five++; }
  const k = Math.max(two, five);
  if (d !== 1n || k > places) return null;
  const scaled = q[0] * 10n ** BigInt(k) / q[1];
  let s = knowAbs(scaled).toString().padStart(k + 1, '0');
  if (k) s = s.slice(0, -k) + '.' + s.slice(-k);
  return (scaled < 0n ? '-' : '') + s;
}
function knowTrim(s) { return s.indexOf('.') < 0 ? s : s.replace(/0+$/, '').replace(/\.$/, ''); }
function knowSig(x, sig) {
  if (typeof x !== 'number' || !isFinite(x)) throw knowErr('not finite');
  if (x === 0) return '0';
  sig = sig || 10;
  let s = Math.abs(x) >= 1e15 || Math.abs(x) < 1e-6 ? 'e' : x.toPrecision(sig);
  if (s.indexOf('e') >= 0) { const p = x.toExponential(sig - 1).split('e'); return knowTrim(p[0]) + '×10^' + Number(p[1]); }
  return knowTrim(s);
}
// Round a non-negative ratio of BigInts half-up to a fixed number of decimal places.
function knowRound(n, d, places) {
  const neg = (n < 0n) !== (d < 0n); n = knowAbs(n); d = knowAbs(d);
  const scaled = (2n * n * 10n ** BigInt(places) + d) / (2n * d);
  let s = scaled.toString().padStart(places + 1, '0');
  if (places) s = s.slice(0, -places) + '.' + s.slice(-places);
  return (neg && scaled !== 0n ? '-' : '') + s;
}
function knowBig(n) {
  const s = knowAbs(n).toString();
  return s.length <= 40 ? n.toString() : '≈ ' + knowSig(knowNum([n, 1n])) + ' (' + s.length + ' digits)';
}
// A rational for people: integers as they are, terminating decimals exactly, others as a fraction and decimal.
function knowShow(q, decimal) {
  if (q[1] === 1n) return knowBig(q[0]);
  const t = knowTerminating(q, 20);
  const short = knowAbs(q[0]).toString().length < 30 && q[1].toString().length < 30;
  if (t !== null && (decimal || !short)) return t;
  if (!short) return '≈ ' + knowSig(knowNum(q));
  if (decimal && t === null) return knowSig(knowNum(q)) + (q[0].toString().length + q[1].toString().length < 16 ? ' (exactly ' + knowFrac(q) + ')' : '');
  return knowFrac(q) + (t !== null ? ' = ' + t : ' ≈ ' + knowSig(knowNum(q)));
}
function knowIRoot(n, k) {
  if (n < 2n) return n;
  const K = BigInt(k);
  let x = 1n << BigInt(Math.ceil(knowBits(n) / k) + 1);
  for (;;) { const y = ((K - 1n) * x + n / x ** (K - 1n)) / K; if (y >= x) break; x = y; }
  while (x ** K > n) x--;
  while ((x + 1n) ** K <= n) x++;
  return x;
}
function knowRoot(q, k) {
  if (q[0] < 0n && k % 2 === 0) return null;
  const r = knowIRoot(knowAbs(q[0]), k), s = knowIRoot(q[1], k), K = BigInt(k);
  if (r ** K !== knowAbs(q[0]) || s ** K !== q[1]) return null;
  return [q[0] < 0n ? -r : r, s];
}
function knowRationalPow(a, b) {
  if (b[1] === 1n) { if (knowAbs(b[0]) > 100000n) return null; return knowPowQ(a, Number(b[0])); }
  if (b[1] > 64n) return null;
  const r = knowRoot(a, Number(b[1]));
  return r && knowAbs(b[0]) <= 100000n ? knowPowQ(r, Number(b[0])) : null;
}
// m = k*k*r with r as square-free as a bounded search can make it.
function knowSquareSplit(m) {
  let k = 1n, r = m;
  for (let p = 2n; p <= 3000n && p * p <= r; p += (p === 2n ? 1n : 2n)) {
    while (r % (p * p) === 0n) { r /= p * p; k *= p; }
  }
  return [k, r];
}

// ---------- Expressions: tokens, parser, exact evaluation ----------
const KNOW_NAMES = ['sqrt', 'cbrt', 'sin', 'cos', 'tan', 'deg', 'ln', 'log', 'exp', 'abs', 'pi'];
function knowTokens(s, vars) {
  s = s.replace(/[×·∙]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/\*\*/g, '^').replace(/[[{]/g, '(').replace(/[\]}]/g, ')');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ') { i++; continue; }
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3}(?![a-zA-Z(]))?/.exec(s.slice(i));
    if (m) { const q = knowParseNum(m[0]); if (!q) throw knowErr('number'); out.push({ t: 'num', q }); i += m[0].length; continue; }
    if (c === 'π') { out.push({ t: 'id', v: 'pi' }); i++; continue; }
    if (c === '√') { out.push({ t: 'id', v: 'sqrt' }); i++; continue; }
    if (/[a-zA-Z]/.test(c)) {
      const w = /^[a-zA-Z]+/.exec(s.slice(i))[0].toLowerCase();
      i += w.length;
      let j = 0, named = false;
      while (j < w.length) {
        const name = KNOW_NAMES.find(f => w.startsWith(f, j));
        if (name) { out.push({ t: 'id', v: name }); j += name.length; named = true; }
        else if (w[j] === 'e') { out.push({ t: 'id', v: 'e' }); j++; }
        else if (vars.indexOf(w[j]) >= 0) { out.push({ t: 'var', v: w[j] }); j++; }
        else throw knowErr('unknown word');
      }
      if (!named && w.length > 2) throw knowErr('a word, not symbols');
      continue;
    }
    if ('+-*/^()!%°'.indexOf(c) >= 0) { out.push({ t: c }); i++; continue; }
    throw knowErr('unexpected character');
  }
  if (out.length > 150) throw knowErr('too long');
  return out;
}
function knowParse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const take = t => { if (tokens[p] && tokens[p].t === t) { p++; return true; } return false; };
  const close = () => { if (!take(')')) throw knowErr('missing )'); };
  function expr() {
    let a = term();
    for (;;) {
      if (take('+')) a = { t: '+', a, b: term() };
      else if (take('-')) a = { t: '-', a, b: term() };
      else return a;
    }
  }
  function term() {
    let a = unary();
    for (;;) {
      const k = peek();
      if (take('*')) a = { t: '*', a, b: unary() };
      else if (take('/')) a = { t: '/', a, b: unary() };
      else if (k && (k.t === 'var' || k.t === 'id' || k.t === '(')) a = { t: '*', a, b: power() };
      else return a;
    }
  }
  function unary() {
    if (take('-')) return { t: 'neg', a: unary() };
    if (take('+')) return unary();
    return power();
  }
  function power() {
    const a = postfix();
    return take('^') ? { t: '^', a, b: unary() } : a;
  }
  function postfix() {
    let a = primary();
    for (;;) {
      const k = peek();
      if (take('!')) a = { t: '!', a };
      else if (take('%')) a = { t: '%', a };
      else if (take('°') || (k && k.t === 'id' && k.v === 'deg' && ++p)) a = { t: 'deg', a };
      else return a;
    }
  }
  function primary() {
    const k = tokens[p++];
    if (!k) throw knowErr('incomplete');
    if (k.t === 'num') return { t: 'num', q: k.q };
    if (k.t === 'var') return { t: 'var', v: k.v };
    if (k.t === '(') { const a = expr(); close(); return a; }
    if (k.t === 'id' && (k.v === 'pi' || k.v === 'e')) return { t: 'const', v: k.v };
    if (k.t === 'id' && k.v !== 'deg') {
      if (take('(')) { const a = expr(); close(); return { t: 'fn', v: k.v, a }; }
      return { t: 'fn', v: k.v, a: power() };
    }
    throw knowErr('unexpected');
  }
  const tree = expr();
  if (p !== tokens.length) throw knowErr('unexpected');
  return tree;
}
function knowHas(n, test) { return !!n && (test(n) || knowHas(n.a, test) || knowHas(n.b, test)); }
function knowHasVar(n) { return knowHas(n, x => x.t === 'var'); }
function knowV(q) { return { q, f: knowNum(q) }; }
function knowVF(f) { if (typeof f !== 'number' || !isFinite(f)) throw knowErr('not a real number'); return { q: null, f }; }
function knowEval(n, info) {
  switch (n.t) {
    case 'num': return knowV(n.q);
    case 'const': return knowVF(n.v === 'pi' ? Math.PI : Math.E);
    case 'var': if (info.env && info.env[n.v]) return info.env[n.v]; throw knowErr('variable');
    case 'neg': { const a = knowEval(n.a, info); return a.q ? knowV(knowNeg(a.q)) : knowVF(-a.f); }
    case '+': case '-': case '*': case '/': {
      const a = knowEval(n.a, info), b = knowEval(n.b, info);
      if (a.deg || b.deg) throw knowErr('degrees outside a trigonometric function');
      if (a.q && b.q) return knowV((n.t === '+' ? knowAdd : n.t === '-' ? knowSub : n.t === '*' ? knowMul : knowDiv)(a.q, b.q));
      if (n.t === '/' && b.f === 0) throw knowErr('division by zero');
      return knowVF(n.t === '+' ? a.f + b.f : n.t === '-' ? a.f - b.f : n.t === '*' ? a.f * b.f : a.f / b.f);
    }
    case '%': { const a = knowEval(n.a, info); return a.q ? knowV(knowDiv(a.q, [100n, 1n])) : knowVF(a.f / 100); }
    case 'deg': { const a = knowEval(n.a, info); return { q: a.q, f: a.f, deg: true }; }
    case '!': {
      const a = knowEval(n.a, info);
      if (!a.q || a.q[1] !== 1n || a.q[0] < 0n || a.q[0] > 1000n) throw knowErr('factorial needs a whole number up to 1000');
      let r = 1n;
      for (let i = 2n; i <= a.q[0]; i++) r *= i;
      return knowV([r, 1n]);
    }
    case '^': {
      const a = knowEval(n.a, info), b = knowEval(n.b, info);
      if (a.q && b.q) { const r = knowRationalPow(a.q, b.q); if (r) return knowV(r); }
      return knowVF(Math.pow(a.f, b.f));
    }
    case 'fn': return knowFn(n, knowEval(n.a, info), info);
  }
  throw knowErr('unsupported');
}
function knowNote(info, text) { if (info.notes.indexOf(text) < 0) info.notes.push(text); }
function knowFn(n, a, info) {
  const f = n.v;
  if (f === 'sin' || f === 'cos' || f === 'tan') {
    if (!a.deg && !knowHas(n.a, x => x.t === 'const' && x.v === 'pi')) throw knowErr('angle unit not given');
    knowNote(info, a.deg ? 'Angles in degrees.' : 'Angles in radians.');
    const x = a.deg ? a.f * Math.PI / 180 : a.f;
    if (f === 'tan' && Math.abs(Math.cos(x)) < 1e-12) throw knowErr('tangent undefined');
    const v = f === 'sin' ? Math.sin(x) : f === 'cos' ? Math.cos(x) : Math.tan(x);
    // Niven's theorem: at rational multiples of pi the only rational sines and cosines are 0, ±1/2, ±1 (tangents 0, ±1).
    const half = Math.round(v * 2);
    if ((a.deg ? a.q : true) && Math.abs(v * 2 - half) < 1e-9 && (f !== 'tan' || half % 2 === 0)) return knowV(knowQ(half, 2));
    return knowVF(v);
  }
  if (a.deg) throw knowErr('degrees outside a trigonometric function');
  if (f === 'abs') return a.q ? knowV([knowAbs(a.q[0]), a.q[1]]) : knowVF(Math.abs(a.f));
  if (f === 'sqrt' || f === 'cbrt') {
    const k = f === 'sqrt' ? 2 : 3;
    if (a.q) { const r = knowRoot(a.q, k); if (r) return knowV(r); }
    if (k === 2 && a.f < 0) throw knowErr('square root of a negative number');
    return knowVF(k === 2 ? Math.sqrt(a.f) : Math.cbrt(a.f));
  }
  if (a.f <= 0 && (f === 'ln' || f === 'log')) throw knowErr('logarithm of a non-positive number');
  if (f === 'log') {
    knowNote(info, 'log means the base-10 logarithm; ln is the natural logarithm.');
    if (a.q) {
      for (const [x, y, s] of [[a.q[0], a.q[1], 1], [a.q[1], a.q[0], -1]]) {
        if (y === 1n && /^10*$/.test(x.toString())) return knowV(knowQ(s * (x.toString().length - 1)));
      }
    }
    return knowVF(Math.log10(a.f));
  }
  if (f === 'ln') return a.q && a.q[0] === 1n && a.q[1] === 1n ? knowV(KNOW_0) : knowVF(Math.log(a.f));
  if (f === 'exp') return a.q && a.q[0] === 0n ? knowV(KNOW_1) : knowVF(Math.exp(a.f));
  throw knowErr('unsupported function');
}
function knowValue(text, vars) { return knowParse(knowTokens(text, vars || '')); }

// ---------- Polynomials in several variables: Map key -> { m: {var: power}, c: rational } ----------
function knowMonoKey(m) { return Object.keys(m).sort().map(v => m[v] === 1 ? v : v + '^' + m[v]).join(''); }
function knowMonoDeg(m) { let d = 0; for (const v in m) d += m[v]; return d; }
function knowTermAdd(P, m, c) {
  const k = knowMonoKey(m), old = P.get(k), n = old ? knowAdd(old.c, c) : c;
  if (n[0] === 0n) P.delete(k); else P.set(k, { m, c: n });
}
function knowPolyConst(c) { const P = new Map(); if (c[0] !== 0n) P.set('', { m: {}, c }); return P; }
function knowPolyAdd(A, B, sign) { const P = new Map(A); for (const t of B.values()) knowTermAdd(P, t.m, sign < 0 ? knowNeg(t.c) : t.c); return P; }
function knowPolyMul(A, B) {
  const P = new Map();
  for (const a of A.values()) for (const b of B.values()) {
    const m = Object.assign({}, a.m);
    for (const v in b.m) m[v] = (m[v] || 0) + b.m[v];
    knowTermAdd(P, m, knowMul(a.c, b.c));
  }
  if (P.size > 300) throw knowErr('too many terms');
  return P;
}
function knowPoly(n) {
  if (!knowHasVar(n)) { const v = knowEval(n, { notes: [] }); if (!v.q) throw knowErr('not exact'); return knowPolyConst(v.q); }
  switch (n.t) {
    case 'var': { const P = new Map(); P.set(n.v, { m: { [n.v]: 1 }, c: KNOW_1 }); return P; }
    case 'neg': return knowPolyAdd(new Map(), knowPoly(n.a), -1);
    case '+': return knowPolyAdd(knowPoly(n.a), knowPoly(n.b), 1);
    case '-': return knowPolyAdd(knowPoly(n.a), knowPoly(n.b), -1);
    case '*': return knowPolyMul(knowPoly(n.a), knowPoly(n.b));
    case '/': {
      if (knowHasVar(n.b)) throw knowErr('division by a variable');
      const c = knowEval(n.b, { notes: [] });
      if (!c.q || c.q[0] === 0n) throw knowErr('division');
      return knowPolyMul(knowPoly(n.a), knowPolyConst(knowDiv(KNOW_1, c.q)));
    }
    case '^': {
      if (knowHasVar(n.b)) throw knowErr('variable exponent');
      const e = knowEval(n.b, { notes: [] });
      if (!e.q || e.q[1] !== 1n || e.q[0] < 0n || e.q[0] > 12n) throw knowErr('power');
      const A = knowPoly(n.a);
      let P = knowPolyConst(KNOW_1);
      for (let i = 0n; i < e.q[0]; i++) P = knowPolyMul(P, A);
      return P;
    }
  }
  throw knowErr('not a polynomial');
}
function knowPolyVars(P) { const s = []; for (const t of P.values()) for (const v in t.m) if (s.indexOf(v) < 0) s.push(v); return s.sort(); }
function knowPolyDeg(P, v) { let d = 0; for (const t of P.values()) d = Math.max(d, v ? (t.m[v] || 0) : knowMonoDeg(t.m)); return d; }
function knowPolyStr(P) {
  const ts = Array.from(P.values()).sort((x, y) => knowMonoDeg(y.m) - knowMonoDeg(x.m) || (knowMonoKey(x.m) < knowMonoKey(y.m) ? -1 : 1));
  if (!ts.length) return '0';
  return ts.map((t, i) => {
    const k = knowMonoKey(t.m), neg = t.c[0] < 0n, c = neg ? knowNeg(t.c) : t.c;
    const body = k === '' ? knowFrac(c) : (c[0] === 1n && c[1] === 1n ? '' : c[1] === 1n ? c[0].toString() : '(' + knowFrac(c) + ')') + k;
    return (i ? (neg ? ' - ' : ' + ') : (neg ? '-' : '')) + body;
  }).join('');
}
function knowCoeffs(P, v) {
  const c = [];
  for (let i = 0; i <= knowPolyDeg(P, v); i++) c.push(KNOW_0);
  for (const t of P.values()) {
    for (const w in t.m) if (w !== v) throw knowErr('more than one variable');
    const e = t.m[v] || 0;
    c[e] = knowAdd(c[e], t.c);
  }
  return c;
}
function knowCoeffPoly(c, v) { const P = new Map(); c.forEach((x, i) => { if (x[0] !== 0n) knowTermAdd(P, i ? { [v]: i } : {}, x); }); return P; }
function knowHorner(c, r) { let s = KNOW_0; for (let i = c.length - 1; i >= 0; i--) s = knowAdd(knowMul(s, r), c[i]); return s; }
function knowDeflate(c, r) {
  const n = c.length - 1, b = new Array(n);
  b[n - 1] = c[n];
  for (let k = n - 1; k >= 1; k--) b[k - 1] = knowAdd(c[k], knowMul(r, b[k]));
  return b;
}
function knowDivisors(n) {
  const out = [];
  for (let i = 1; i * i <= n; i++) if (n % i === 0) { out.push(i); if (i * i !== n) out.push(n / i); }
  return out.sort((a, b) => a - b);
}
function knowRationalRoot(c) {
  let L = 1n;
  for (const x of c) L = L / knowGcd(L, x[1]) * x[1];
  const a = c.map(x => x[0] * (L / x[1]));
  const a0 = knowAbs(a[0]), an = knowAbs(a[a.length - 1]);
  if (a0 > 10000000000n || an > 10000000000n) return null;
  const P = knowDivisors(Number(a0)), Q = knowDivisors(Number(an));
  if (P.length * Q.length > 3000) return null;
  for (const q of Q) for (const p of P) for (const s of [1n, -1n]) {
    const r = knowQ(s * BigInt(p), BigInt(q));
    if (knowHorner(c, r)[0] === 0n) return r;
  }
  return null;
}
// Roots of a polynomial given by rational coefficients (index = power). Returns { roots: [text], approx: [text] },
// { all: true }, { none: true }, or null when it cannot solve exactly.
function knowRoots(c, v) {
  let deg = c.length - 1;
  while (deg > 0 && c[deg][0] === 0n) deg--;
  c = c.slice(0, deg + 1);
  if (deg === 0) return c[0][0] === 0n ? { all: true } : { none: true };
  const roots = [], approx = [], qs = [];
  const add = q => { qs.push(q); roots.push(knowFrac(q)); approx.push(knowSig(knowNum(q))); };
  while (c[0][0] === 0n) { add(KNOW_0); c = c.slice(1); }
  while (c.length - 1 > 2) { const r = knowRationalRoot(c); if (!r) return null; add(r); c = knowDeflate(c, r); }
  if (c.length === 2) add(knowDiv(knowNeg(c[0]), c[1]));
  if (c.length === 3) {
    const a = c[2], b = c[1], k = c[0];
    const D = knowSub(knowMul(b, b), knowMul([4n, 1n], knowMul(a, k)));
    const two = knowMul([2n, 1n], a), u = knowDiv(knowNeg(b), two);
    const exact = knowRoot(D, 2);
    if (exact) { add(knowDiv(knowSub(knowNeg(b), exact), two)); add(knowDiv(knowAdd(knowNeg(b), exact), two)); }
    else {
      const neg = D[0] < 0n, m = knowAbs(D[0]) * D[1], split = knowSquareSplit(m);
      const w = knowDiv([split[0], 1n], [D[1] * knowAbs(two[0]), two[1]]);
      const rad = (split[1] === 1n ? '' : '√' + split[1]) + (neg ? 'i' : '');
      const coef = w[0] === 1n ? '' : w[0].toString();
      const tail = (coef + rad || '1') + (w[1] === 1n ? '' : '/' + w[1]);
      roots.push((u[0] === 0n ? '±' : knowFrac(u) + ' ± ') + tail);
      const uf = knowNum(u), wf = knowNum(w) * Math.sqrt(Number(split[1]));
      approx.push(neg ? knowSig(uf) + ' ± ' + knowSig(wf) + 'i' : knowSig(uf - wf) + ', ' + knowSig(uf + wf));
    }
  }
  if (qs.length === roots.length) { qs.sort(knowCmp); return { roots: qs.map(knowFrac), approx: qs.map(q => knowSig(knowNum(q))) }; }
  return { roots, approx };
}
function knowRootText(r, v) {
  const seen = [];
  for (const x of r.roots) { const s = seen.find(y => y.x === x); if (s) s.n++; else seen.push({ x, n: 1 }); }
  return seen.map(s => v + ' = ' + s.x + (s.n === 2 ? ' (double root)' : s.n > 2 ? ' (multiplicity ' + s.n + ')' : '')).join(', ');
}

// ---------- Equations, systems and factoring ----------
const KNOW_VARS = 'abcdmnpqrstuvwxyz';
function knowEquation(text) {
  const sides = text.split('=');
  if (sides.length !== 2 || !sides[0].trim() || !sides[1].trim()) throw knowErr('not one equation');
  return knowPolyAdd(knowPoly(knowValue(sides[0], KNOW_VARS)), knowPoly(knowValue(sides[1], KNOW_VARS)), -1);
}
function knowAlgebra(o, l) {
  let target = null, body = null, m;
  if ((m = /^(?:solve|find)\s+(?:for\s+)?([a-z])\s*(?::|,|if|when|given|such that|from|in)\s*(.+)$/.exec(l))) { target = m[1]; body = m[2]; }
  else if ((m = /^(?:solve|find the roots of|find the solution of|roots of)\s*:?\s*(.+?)(?:,?\s+for\s+([a-z]))?$/.exec(l))) { body = m[1]; target = m[2] || null; }
  else if (/^[^a-z]*[a-z][^=]*=/.test(l) && !/[a-z]{3}/.test(l.replace(/sqrt|cbrt|abs|sin|cos|tan|log|exp/g, ''))) body = l;
  else if ((m = /^(?:factor|factorise|factorize)\s+(.+)$/.exec(l))) return knowFactorPoly(m[1]);
  if (!body || body.indexOf('=') < 0) return null;
  const eqs = body.split(/\s*(?:,|;|\band\b)\s*/).filter(Boolean).map(knowEquation);
  const vars = [];
  for (const P of eqs) for (const v of knowPolyVars(P)) if (vars.indexOf(v) < 0) vars.push(v);
  vars.sort();
  if (!vars.length) return eqs.length === 1 ? { engine: 'algebra', title: 'Equation', answer: eqs[0].size ? 'No solution: the equation reduces to ' + knowPolyStr(eqs[0]) + ' = 0.' : 'Every value satisfies it (identity).', steps: [] } : null;
  if (eqs.length === 1 && vars.length === 1) {
    const v = vars[0], c = knowCoeffs(eqs[0], v);
    if (target && target !== v) return null;
    const r = knowRoots(c, v);
    if (!r) return null;
    const steps = ['Move every term to one side: ' + knowPolyStr(eqs[0]) + ' = 0.'];
    if (c.length === 3 && c[2][0] !== 0n) steps.push('Quadratic formula with a = ' + knowFrac(c[2]) + ', b = ' + knowFrac(c[1]) + ', c = ' + knowFrac(c[0]) + '; discriminant b² - 4ac = ' + knowFrac(knowSub(knowMul(c[1], c[1]), knowMul([4n, 1n], knowMul(c[2], c[0])))) + '.');
    if (c.length > 3) steps.push('Rational roots found by the rational root theorem and divided out.');
    if (r.all) return { engine: 'algebra', title: 'Equation', answer: 'Every value of ' + v + ' satisfies it (identity).', steps };
    if (r.none) return { engine: 'algebra', title: 'Equation', answer: 'No solution.', steps };
    if (r.approx.length) steps.push('Decimal: ' + r.approx.join(', ') + '.');
    return { engine: 'algebra', title: 'Equation in ' + v, answer: knowRootText(r, v), steps, assumptions: c.length === 3 && /i/.test(r.roots.join('')) ? ['Complex roots shown; there is no real solution.'] : [] };
  }
  if (eqs.length === 1 && target) {
    const P = eqs[0];
    if (knowPolyDeg(P, target) !== 1) return null;
    const coef = new Map(), rest = new Map();
    for (const t of P.values()) {
      if (t.m[target]) { const m = Object.assign({}, t.m); delete m[target]; knowTermAdd(coef, m, t.c); }
      else knowTermAdd(rest, t.m, t.c);
    }
    let right = knowPolyAdd(new Map(), rest, -1);
    if (Array.from(coef.values()).every(t => t.c[0] < 0n)) { right = knowPolyAdd(new Map(), right, -1); for (const [k, t] of coef) coef.set(k, { m: t.m, c: knowNeg(t.c) }); }
    const c = coef.size === 1 && coef.has('') ? coef.get('').c : null;
    const wrap = Q => Q.size > 1 ? '(' + knowPolyStr(Q) + ')' : knowPolyStr(Q);
    const answer = c ? knowPolyStr(knowPolyMul(right, knowPolyConst(knowDiv(KNOW_1, c)))) : wrap(right) + '/' + wrap(coef);
    return { engine: 'algebra', title: 'Solve for ' + target, answer: target + ' = ' + answer, steps: ['Collect the ' + target + ' terms: ' + wrap(coef) + '·' + target + ' = ' + knowPolyStr(right) + '.'], assumptions: c ? [] : ['Assumes ' + knowPolyStr(coef) + ' ≠ 0.'] };
  }
  if (eqs.length < 2 || vars.length > 5 || eqs.some(P => knowPolyDeg(P) > 1)) return null;
  const rows = eqs.map(P => {
    const row = vars.map(() => KNOW_0);
    let k = KNOW_0;
    for (const t of P.values()) { const ks = Object.keys(t.m); if (!ks.length) k = t.c; else row[vars.indexOf(ks[0])] = t.c; }
    row.push(knowNeg(k));
    return row;
  });
  const R = knowRref(rows, vars.length);
  const steps = ['Gaussian elimination on the augmented matrix ' + knowMatStr(rows) + '.'];
  if (R.m.some(row => row.slice(0, vars.length).every(x => x[0] === 0n) && row[vars.length][0] !== 0n)) return { engine: 'algebra', title: 'Linear system', answer: 'No solution: the equations are inconsistent.', steps };
  if (R.rank < vars.length) return { engine: 'algebra', title: 'Linear system', answer: 'Infinitely many solutions: the equations are dependent.', steps };
  return { engine: 'algebra', title: 'Linear system', answer: vars.map((v, i) => v + ' = ' + knowFrac(R.m[i][vars.length])).join(', '), steps };
}
function knowFactorPoly(text) {
  const P = knowPoly(knowValue(text, KNOW_VARS)), vars = knowPolyVars(P);
  if (vars.length !== 1 || knowPolyDeg(P) < 2) return null;
  const v = vars[0];
  let c = knowCoeffs(P, v);
  const lead = c[c.length - 1], factors = [];
  while (c.length > 1) {
    const r = c[0][0] === 0n ? KNOW_0 : knowRationalRoot(c);
    if (!r) break;
    factors.push('(' + (r[1] === 1n ? '' : r[1]) + v + (r[0] === 0n ? '' : r[0] > 0n ? ' - ' + r[0] : ' + ' + (-r[0])) + ')');
    const scale = [r[1], 1n];
    c = knowDeflate(c, r).map(x => knowDiv(x, scale));
  }
  if (!factors.length) return null;
  const restLead = c[c.length - 1];
  const rest = c.length > 1 ? '(' + knowPolyStr(knowCoeffPoly(c.map(x => knowDiv(x, restLead)), v)) + ')' : '';
  const k = c.length > 1 ? restLead : c[0];
  const counts = [];
  for (const f of factors) { const s = counts.find(x => x.f === f); if (s) s.n++; else counts.push({ f, n: 1 }); }
  const body = counts.map(x => x.f + (x.n > 1 ? '^' + x.n : '')).join('') + rest;
  const ks = k[0] === 1n && k[1] === 1n ? '' : k[0] === -1n && k[1] === 1n ? '-' : knowFrac(k);
  return { engine: 'algebra', title: 'Factorisation', answer: knowPolyStr(P) + ' = ' + ks + body, steps: ['Rational roots by the rational root theorem; each root r gives a factor.', lead ? 'Leading coefficient ' + knowFrac(lead) + '.' : ''].filter(Boolean), assumptions: rest ? ['The remaining factor has no rational roots.'] : [] };
}

// ---------- Calculus of polynomials ----------
function knowCalculus(o, l) {
  let m, kind, body, v, from, to, order = 1;
  if ((m = /^(?:the\s+)?(second\s+|third\s+)?(?:derivative|differentiation)\s+of\s+(.+?)(?:\s+(?:with respect to|wrt|w\.r\.t\.?)\s+([a-z]))?$/.exec(l)) ||
      (m = /^(second\s+)?differentiate\s+(.+?)(?:\s+(?:with respect to|wrt|w\.r\.t\.?)\s+([a-z]))?$/.exec(l))) { kind = 'd'; order = m[1] ? (/second/.test(m[1]) ? 2 : 3) : 1; body = m[2]; v = m[3]; }
  else if ((m = /^d\/d([a-z])\s*(.+)$/.exec(l))) { kind = 'd'; v = m[1]; body = m[2]; }
  else if ((m = /^(?:the\s+)?(?:indefinite\s+|definite\s+)?(?:integral\s+of|integrate|∫)\s*(.+?)(?:\s*d([a-z]))?(?:\s+from\s+(\S+)\s+to\s+(\S+))?$/.exec(l))) { kind = 'i'; body = m[1]; v = m[2]; from = m[3]; to = m[4]; }
  else return null;
  const P = knowPoly(knowValue(body, KNOW_VARS)), vars = knowPolyVars(P);
  if (!v) { if (vars.length > 1) return null; v = vars[0] || 'x'; }
  if (vars.some(w => w !== v)) return null;
  let c = knowCoeffs(P, v);
  if (kind === 'd') {
    for (let k = 0; k < order; k++) c = c.slice(1).map((x, i) => knowMul(x, [BigInt(i + 1), 1n]));
    const D = knowCoeffPoly(c, v);
    return { engine: 'calculus', title: (order > 1 ? (order === 2 ? 'Second' : 'Third') + ' derivative' : 'Derivative'), answer: knowPolyStr(D), steps: ['Power rule: d/d' + v + ' ' + v + '^n = n·' + v + '^(n-1), applied to ' + knowPolyStr(P) + '.'] };
  }
  const I = [KNOW_0].concat(c.map((x, i) => knowDiv(x, [BigInt(i + 1), 1n])));
  const F = knowCoeffPoly(I, v);
  if (from === undefined) return { engine: 'calculus', title: 'Integral', answer: knowPolyStr(F) + ' + C', steps: ['Power rule: ∫' + v + '^n d' + v + ' = ' + v + '^(n+1)/(n+1), applied to ' + knowPolyStr(P) + '.'], assumptions: ['C is an arbitrary constant.'] };
  const a = knowEval(knowValue(from), { notes: [] }), b = knowEval(knowValue(to), { notes: [] });
  if (!a.q || !b.q) return null;
  const val = knowSub(knowHorner(I, b.q), knowHorner(I, a.q));
  return { engine: 'calculus', title: 'Definite integral', answer: knowShow(val), steps: ['Antiderivative F(' + v + ') = ' + knowPolyStr(F) + '.', 'F(' + knowFrac(b.q) + ') - F(' + knowFrac(a.q) + ') = ' + knowFrac(knowHorner(I, b.q)) + ' - ' + knowFrac(knowHorner(I, a.q)) + '.'] };
}

// ---------- Matrices ----------
function knowRref(rows, cols) {
  const m = rows.map(r => r.slice());
  let rank = 0;
  for (let c = 0; c < cols && rank < m.length; c++) {
    const p = m.findIndex((r, i) => i >= rank && r[c][0] !== 0n);
    if (p < 0) continue;
    const tmp = m[rank]; m[rank] = m[p]; m[p] = tmp;
    const pv = m[rank][c];
    m[rank] = m[rank].map(x => knowDiv(x, pv));
    for (let i = 0; i < m.length; i++) if (i !== rank && m[i][c][0] !== 0n) { const f = m[i][c]; m[i] = m[i].map((x, j) => knowSub(x, knowMul(f, m[rank][j]))); }
    rank++;
  }
  return { m, rank };
}
function knowMatStr(M) { return '[' + M.map(r => '[' + r.map(knowFrac).join(', ') + ']').join(', ') + ']'; }
function knowMatMul(A, B) {
  if (A[0].length !== B.length) throw knowErr('sizes do not match');
  return A.map(r => B[0].map((_, j) => r.reduce((s, x, k) => knowAdd(s, knowMul(x, B[k][j])), KNOW_0)));
}
function knowDet(A) {
  const m = A.map(r => r.slice()), n = m.length;
  let det = KNOW_1;
  for (let c = 0; c < n; c++) {
    const p = m.findIndex((r, i) => i >= c && r[c][0] !== 0n);
    if (p < 0) return KNOW_0;
    if (p !== c) { const t = m[c]; m[c] = m[p]; m[p] = t; det = knowNeg(det); }
    det = knowMul(det, m[c][c]);
    for (let i = c + 1; i < n; i++) { const f = knowDiv(m[i][c], m[c][c]); m[i] = m[i].map((x, j) => knowSub(x, knowMul(f, m[c][j]))); }
  }
  return det;
}
function knowCharPoly(A) {
  // Faddeev-LeVerrier: coefficients of det(λI - A), index = power.
  const n = A.length, c = new Array(n + 1).fill(KNOW_0);
  c[n] = KNOW_1;
  let M = A.map(r => r.map(() => KNOW_0));
  for (let k = 1; k <= n; k++) {
    M = knowMatMul(A, M).map((r, i) => r.map((x, j) => i === j ? knowAdd(x, c[n - k + 1]) : x));
    const AM = knowMatMul(A, M);
    let tr = KNOW_0;
    for (let i = 0; i < n; i++) tr = knowAdd(tr, AM[i][i]);
    c[n - k] = knowDiv(knowNeg(tr), [BigInt(k), 1n]);
  }
  return c;
}
function knowMatrices(o, l) {
  const found = [];
  const t = l.replace(/\[\s*\[[^[\]]*\](?:\s*,?\s*\[[^[\]]*\])*\s*\]/g, s => {
    const rows = s.slice(1, -1).match(/\[[^[\]]*\]/g).map(r => r.slice(1, -1).trim().split(/\s*,\s*|\s+/).map(x => { const q = knowParseNum(x); if (!q) throw knowErr('entry'); return q; }));
    if (rows.length > 8 || rows.some(r => r.length !== rows[0].length || r.length > 8)) throw knowErr('matrix shape');
    found.push(rows);
    return ' M ';
  }).replace(/\s+/g, ' ').replace(/[×·]/g, '*').trim();
  if (!found.length) return null;
  const A = found[0], B = found[1], sq = A.length === A[0].length, res = (title, answer, steps) => ({ engine: 'matrices', title, answer, steps: steps || [] });
  if (found.length === 1) {
    if (/^(?:the )?(?:determinant|det) (?:of )?\(? ?M ?\)?$/.test(t) && sq) return res('Determinant', knowFrac(knowDet(A)), ['Row reduction to triangular form; the determinant is the product of the pivots.']);
    if (/^(?:the )?trace (?:of )?M$/.test(t) && sq) return res('Trace', knowFrac(A.reduce((s, r, i) => knowAdd(s, r[i]), KNOW_0)));
    if (/^(?:the )?transpose (?:of )?M$|^M ?\^ ?t$/.test(t)) return res('Transpose', knowMatStr(A[0].map((_, j) => A.map(r => r[j]))));
    if (/^(?:the )?rank (?:of )?M$/.test(t)) return res('Rank', String(knowRref(A, A[0].length).rank));
    if (/^(?:the )?inverse (?:of )?M$|^M ?\^ ?\(?-1\)?$/.test(t) && sq) {
      const n = A.length, R = knowRref(A.map((r, i) => r.concat(A.map((_, j) => i === j ? KNOW_1 : KNOW_0))), n);
      if (R.rank < n) return res('Inverse', 'No inverse: the matrix is singular (determinant 0).');
      return res('Inverse', knowMatStr(R.m.map(r => r.slice(n))), ['Gauss-Jordan elimination on [A | I].']);
    }
    let m;
    if ((m = /^M ?\^ ?(\d{1,2})$/.exec(t)) && sq) { let P = A; for (let i = 1; i < Number(m[1]); i++) P = knowMatMul(P, A); return res('Matrix power', knowMatStr(P)); }
    if (/^(?:the )?(?:eigenvalues|eigen values) (?:of )?M$/.test(t) && sq && A.length <= 4) {
      const c = knowCharPoly(A), r = knowRoots(c, 'λ');
      if (!r || !r.roots) return null;
      return res('Eigenvalues', knowRootText(r, 'λ'), ['Characteristic polynomial det(λI - A) = ' + knowPolyStr(knowCoeffPoly(c, 'λ')) + '.']);
    }
    return null;
  }
  if (found.length !== 2) return null;
  if (/^(?:multiply )?M ?(?:\*|x|times|by|and) ?M$|^(?:the )?product of M and M$/.test(t)) return res('Matrix product', knowMatStr(knowMatMul(A, B)));
  const same = A.length === B.length && A[0].length === B[0].length;
  if (/^M ?\+ ?M$|^(?:add|sum of) M and M$/.test(t) && same) return res('Matrix sum', knowMatStr(A.map((r, i) => r.map((x, j) => knowAdd(x, B[i][j])))));
  if (/^M ?- ?M$|^subtract M from M$/.test(t) && same) {
    const [X, Y] = /^subtract/.test(t) ? [B, A] : [A, B];
    return res('Matrix difference', knowMatStr(X.map((r, i) => r.map((x, j) => knowSub(x, Y[i][j])))));
  }
  return null;
}

// ---------- Statistics, probability, number theory ----------
function knowList(s) {
  const parts = s.replace(/^[[(]|[\])]$/g, '').trim().split(/\s*(?:,|;|\band\b)\s*|\s+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 10000) return null;
  const q = parts.map(knowParseNum);
  return q.some(x => !x) ? null : q;
}
function knowStats(o, l) {
  const m = /^(?:the\s+)?(mean|average|arithmetic mean|median|mode|range|sum|total|variance|sample variance|population variance|standard deviation|sample standard deviation|population standard deviation|std dev|sd|summary statistics|statistics|summary|describe)\s+(?:of\s+)?(?:the\s+)?(?:numbers\s+|data\s+|values\s+|set\s+)?:?\s*([-+\d.,;\s/[\]()]+|.*\d.*)$/.exec(l);
  if (!m) return null;
  const xs = knowList(m[2]);
  if (!xs) return null;
  const n = xs.length, N = [BigInt(n), 1n], sorted = xs.slice().sort(knowCmp);
  const sum = xs.reduce(knowAdd, KNOW_0), mean = knowDiv(sum, N);
  const median = knowDiv(knowAdd(sorted[(n - 1) >> 1], sorted[n >> 1]), [2n, 1n]);
  const counts = new Map();
  for (const x of xs) { const k = knowFrac(x); counts.set(k, (counts.get(k) || 0) + 1); }
  const top = Math.max.apply(null, Array.from(counts.values()));
  const modes = top > 1 ? Array.from(counts.keys()).filter(k => counts.get(k) === top) : [];
  const ss = xs.reduce((s, x) => { const d = knowSub(x, mean); return knowAdd(s, knowMul(d, d)); }, KNOW_0);
  const pv = knowDiv(ss, N), sv = n > 1 ? knowDiv(ss, [BigInt(n - 1), 1n]) : null;
  const sd = q => { const r = knowRoot(q, 2); return r ? knowShow(r, true) : knowSig(Math.sqrt(knowNum(q))); };
  const kind = m[1], res = (title, answer, extra) => ({ engine: 'statistics', title, answer, steps: ['n = ' + n + ', sum = ' + knowShow(sum, true) + ', mean = ' + knowShow(mean, true) + '.'].concat(extra || []) });
  if (/mean|average/.test(kind)) return res('Mean', knowShow(mean, true));
  if (kind === 'median') return res('Median', knowShow(median, true), ['Sorted: ' + sorted.map(x => knowShow(x, true)).join(', ') + '.']);
  if (kind === 'mode') return res('Mode', modes.length ? modes.join(', ') : 'No mode: every value occurs once.');
  if (kind === 'range') return res('Range', knowShow(knowSub(sorted[n - 1], sorted[0]), true));
  if (kind === 'sum' || kind === 'total') return res('Sum', knowShow(sum, true));
  const both = (f, label) => 'population ' + label + ' = ' + f(pv) + (sv ? ', sample ' + label + ' = ' + f(sv) : '');
  if (/variance/.test(kind)) {
    if (/sample/.test(kind)) return sv ? res('Sample variance', knowShow(sv, true), ['Divides by n - 1.']) : null;
    if (/population/.test(kind)) return res('Population variance', knowShow(pv, true), ['Divides by n.']);
    return res('Variance', both(q => knowShow(q, true), 'variance'), ['Population divides by n, sample by n - 1.']);
  }
  if (/standard deviation|std|sd/.test(kind)) {
    if (/sample/.test(kind)) return sv ? res('Sample standard deviation', sd(sv)) : null;
    if (/population/.test(kind)) return res('Population standard deviation', sd(pv));
    return res('Standard deviation', both(sd, 'SD'), ['Population divides by n, sample by n - 1.']);
  }
  return res('Summary statistics', ['mean ' + knowShow(mean, true), 'median ' + knowShow(median, true), 'mode ' + (modes.length ? modes.join(', ') : 'none'), 'min ' + knowShow(sorted[0], true), 'max ' + knowShow(sorted[n - 1], true), both(sd, 'SD')].join('; '));
}
function knowChoose(n, k) { if (k < 0n || k > n) return 0n; if (k > n - k) k = n - k; let r = 1n; for (let i = 1n; i <= k; i++) r = r * (n - k + i) / i; return r; }
function knowPerm(n, k) { if (k < 0n || k > n) return 0n; let r = 1n; for (let i = 0n; i < k; i++) r *= n - i; return r; }
function knowCombinatorics(o, l) {
  const s = l.replace(/\s+/g, ' ');
  let m = /^(?:c|ncr|combinations?)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)$|^(\d+)\s*c\s*(\d+)$|^(\d+) choose (\d+)$|^(?:number of )?combinations of (\d+) (?:items |things |objects )?taken (\d+) at a time$/.exec(s);
  let perm = false;
  if (!m) { m = /^(?:p|npr|permutations?)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)$|^(\d+)\s*p\s*(\d+)$|^(?:number of )?permutations of (\d+) (?:items |things |objects )?taken (\d+) at a time$/.exec(s); perm = true; }
  if (m) {
    const g = m.slice(1).filter(x => x !== undefined), n = BigInt(g[0]), k = BigInt(g[1]);
    if (n > 5000n) return null;
    const v = perm ? knowPerm(n, k) : knowChoose(n, k);
    return { engine: 'combinatorics', title: perm ? 'Permutations' : 'Combinations', answer: knowBig(v), steps: [perm ? 'P(n, k) = n!/(n - k)! with n = ' + n + ', k = ' + k + '.' : 'C(n, k) = n!/(k!(n - k)!) with n = ' + n + ', k = ' + k + '.'] };
  }
  m = /^(?:the )?probability of (?:getting |rolling )?(exactly |at least |at most |more than |fewer than |less than )?(\d+) (heads|tails|sixes|successes) (?:in|from|out of|with) (\d+) (?:fair )?(?:coin |die |dice )?(?:flips|tosses|throws|rolls|trials|tries)(?:,? (?:with |if )?p ?= ?([\d./]+))?$/.exec(s);
  if (m) {
    const n = Number(m[4]), k = Number(m[2]), mode = (m[1] || 'exactly ').trim();
    if (n > 1000 || k > n) return null;
    let p = m[3] === 'sixes' ? knowQ(1, 6) : m[3] === 'successes' ? null : knowQ(1, 2);
    if (m[5]) p = knowParseNum(m[5]);
    if (!p || knowCmp(p, KNOW_0) < 0 || knowCmp(p, KNOW_1) > 0) return null;
    const ok = i => mode === 'exactly' ? i === k : mode === 'at least' ? i >= k : mode === 'at most' ? i <= k : mode === 'more than' ? i > k : i < k;
    let total = KNOW_0;
    for (let i = 0; i <= n; i++) if (ok(i)) total = knowAdd(total, knowMul([knowChoose(BigInt(n), BigInt(i)), 1n], knowMul(knowPowQ(p, i), knowPowQ(knowSub(KNOW_1, p), n - i))));
    return { engine: 'probability', title: 'Binomial probability', answer: knowShow(total), steps: ['Binomial with n = ' + n + ', p = ' + knowFrac(p) + ': P(X = i) = C(n, i)·p^i·(1 - p)^(n - i), summed for ' + mode + ' ' + k + '.'], assumptions: [m[3] === 'sixes' ? 'A fair six-sided die.' : m[3] === 'successes' ? 'Independent trials.' : 'A fair coin, independent tosses.'] };
  }
  m = /^(?:the )?probability of (?:getting |rolling )?a (?:sum|total) of (\d+) (?:with|on|using|when rolling) (\d+|two|three|four) (?:fair )?dice$/.exec(s);
  if (m) {
    const n = { two: 2, three: 3, four: 4 }[m[2]] || Number(m[2]), target = Number(m[1]);
    if (n < 1 || n > 20) return null;
    let ways = [1n];
    for (let d = 0; d < n; d++) { const next = new Array(ways.length + 6).fill(0n); ways.forEach((w, s2) => { for (let f = 1; f <= 6; f++) next[s2 + f] += w; }); ways = next; }
    const w = ways[target] || 0n, all = 6n ** BigInt(n);
    return { engine: 'probability', title: 'Dice probability', answer: knowShow(knowQ(w, all)), steps: [w + ' of ' + all + ' equally likely outcomes give a sum of ' + target + '.'], assumptions: ['Fair six-sided dice.'] };
  }
  return null;
}
function knowIsPrime(n) {
  if (n < 2n) return false;
  for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) { if (n === p) return true; if (n % p === 0n) return false; }
  let d = n - 1n, s = 0;
  while (d % 2n === 0n) { d /= 2n; s++; }
  const pow = (b, e) => { let r = 1n; b %= n; while (e > 0n) { if (e & 1n) r = r * b % n; b = b * b % n; e >>= 1n; } return r; };
  for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
    let x = pow(a, d);
    if (x === 1n || x === n - 1n) continue;
    let comp = true;
    for (let i = 1; i < s && comp; i++) { x = x * x % n; if (x === n - 1n) comp = false; }
    if (comp) return false;
  }
  return true;
}
function knowFactor(n) {
  const f = [];
  for (let p = 2n; p * p <= n && p < 200000n; p += p === 2n ? 1n : 2n) while (n % p === 0n) { f.push(p); n /= p; }
  if (n > 1n) { if (!knowIsPrime(n) && n >= 40000000000n) return null; f.push(n); }
  return f;
}
function knowNumberTheory(o, l) {
  let m;
  const big = s => { if (s.length > 25) throw knowErr('too large'); return BigInt(s); };
  if ((m = /^is (\d+) (?:a )?prime(?: number)?$/.exec(l))) {
    const n = big(m[1]), p = knowIsPrime(n), f = p || n < 2n ? null : knowFactor(n);
    return { engine: 'number-theory', title: 'Primality', answer: p ? m[1] + ' is prime.' : m[1] + ' is not prime' + (f ? ' (' + f.join(' × ') + ').' : '.'), steps: ['Deterministic Miller-Rabin test with the first 12 prime bases (exact below 3.3×10^24).'] };
  }
  if ((m = /^(?:the )?(?:prime factori[sz]ation|prime factors|factori[sz]e|factor) (?:of )?(\d+)$/.exec(l))) {
    const n = big(m[1]); if (n < 2n) return null;
    const f = knowFactor(n); if (!f) return null;
    if (f.length === 1) return { engine: 'number-theory', title: 'Prime factorisation', answer: m[1] + ' is prime.', steps: ['Deterministic Miller-Rabin test.'] };
    const g = []; for (const p of f) { const x = g.find(y => y.p === p); if (x) x.n++; else g.push({ p, n: 1 }); }
    return { engine: 'number-theory', title: 'Prime factorisation', answer: m[1] + ' = ' + g.map(x => x.p + (x.n > 1 ? '^' + x.n : '')).join(' × '), steps: ['Trial division, with a Miller-Rabin check on what remains.'] };
  }
  if ((m = /^(?:the )?(gcd|hcf|gcf|greatest common divisor|highest common factor|greatest common factor|lcm|least common multiple|lowest common multiple) (?:of )?(\d[\d,\s]*(?:and \d+)?)$/.exec(l))) {
    const xs = m[2].split(/\s*(?:,|\band\b)\s*|\s+/).filter(Boolean).map(big);
    if (xs.length < 2) return null;
    const lcm = /lcm|multiple/.test(m[1]);
    const v = xs.reduce((a, b) => lcm ? (a === 0n || b === 0n ? 0n : a / knowGcd(a, b) * b) : knowGcd(a, b));
    return { engine: 'number-theory', title: lcm ? 'Least common multiple' : 'Greatest common divisor', answer: v.toString(), steps: [lcm ? 'lcm(a, b) = a·b / gcd(a, b), applied in turn.' : 'Euclid\'s algorithm, applied in turn.'] };
  }
  if ((m = /^(?:the )?(?:divisors|factors) of (\d+)$/.exec(l))) {
    const n = Number(m[1]); if (n < 1 || n > 1e12) return null;
    const d = knowDivisors(n);
    return { engine: 'number-theory', title: 'Divisors', answer: d.join(', '), steps: [d.length + ' divisors.'] };
  }
  if ((m = /^(-?\d+) mod (\d+)$|^(?:the )?remainder (?:when|of) (-?\d+) (?:is )?divided by (\d+)$/.exec(l))) {
    const g = m.slice(1).filter(x => x !== undefined), a = big(g[0]), b = big(g[1]);
    if (b === 0n) return null;
    return { engine: 'number-theory', title: 'Remainder', answer: (((a % b) + b) % b).toString(), steps: [g[0] + ' = ' + b + ' × ' + ((a - (((a % b) + b) % b)) / b) + ' + ' + (((a % b) + b) % b) + '.'] };
  }
  if ((m = /^is (\d{1,4}) a leap year$/.exec(l))) {
    const y = Number(m[1]), leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return { engine: 'dates', title: 'Leap year', answer: y + (leap ? ' is a leap year.' : ' is not a leap year.'), steps: ['Gregorian rule: divisible by 4, except centuries not divisible by 400.'] };
  }
  return null;
}

// ---------- Percentages and arithmetic ----------
function knowPercent(o, l) {
  const N = '([+-]?\\d+(?:\\.\\d+)?)', P = '\\s*(?:%|percent)';
  const tries = [
    [new RegExp('^(increase|raise|decrease|reduce) ' + N + ' by ' + N + P + '$'), m => { const up = /increase|raise/.test(m[1]); const r = knowMul(knowParseNum(m[2]), knowAdd(KNOW_1, knowDiv(up ? knowParseNum(m[3]) : knowNeg(knowParseNum(m[3])), [100n, 1n]))); return ['Percentage change', knowShow(r, true), m[2] + ' × (1 ' + (up ? '+' : '-') + ' ' + m[3] + '/100).']; }],
    [new RegExp('^' + N + ' is what (?:percent|%|percentage) of ' + N + '$|^what (?:percent|%|percentage) of ' + N + ' is ' + N + '$|^' + N + ' as a percent(?:age)? of ' + N + '$'), m => { const g = m.slice(1).filter(x => x !== undefined); const [a, b] = /^what/.test(m[0]) ? [g[1], g[0]] : [g[0], g[1]]; return ['Percentage', knowShow(knowDiv(knowMul(knowParseNum(a), [100n, 1n]), knowParseNum(b)), true) + '%', a + ' / ' + b + ' × 100.']; }],
    [new RegExp('^(?:the )?percent(?:age)? (?:change|increase|decrease) from ' + N + ' to ' + N + '$'), m => { const a = knowParseNum(m[1]), b = knowParseNum(m[2]); return ['Percentage change', knowShow(knowDiv(knowMul(knowSub(b, a), [100n, 1n]), a), true) + '%', '(' + m[2] + ' - ' + m[1] + ') / ' + m[1] + ' × 100.']; }],
  ];
  for (const [re, f] of tries) { const m = re.exec(l); if (m) { const r = f(m); return { engine: 'arithmetic', title: r[0], answer: r[1], steps: [r[2]] }; } }
  return null;
}
function knowArithmetic(o, l) {
  let x = l.replace(/^(?:simplify|evaluate)\s+/, '').replace(/\s*=\s*$/, '')
    .replace(/(\d)\s*x\s*(?=\d)/g, '$1*').replace(/\bmultiplied by\b|\btimes\b/g, '*').replace(/\bdivided by\b/g, '/').replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-')
    .replace(/\bsquare root of\b/g, 'sqrt ').replace(/\bcube root of\b/g, 'cbrt ').replace(/\bsquared\b/g, '^2').replace(/\bcubed\b/g, '^3')
    .replace(/\b(?:to the power of|raised to(?: the power of)?)\b/g, '^').replace(/\bfactorial of (\d+)/g, '$1!').replace(/(\d+) factorial\b/g, '$1!')
    .replace(/\s*(?:%|percent)\s*of\s*/g, '%*').replace(/\bpercent\b/g, '%').replace(/(\d),(?=\d{3}\b)/g, '$1');
  if (!/\d|pi|π/.test(x) || /[a-z]{2,}/.test(x.replace(/sqrt|cbrt|sin|cos|tan|deg|ln|log|exp|abs|pi/g, ''))) return null;
  const tree = knowValue(x, '');
  if (tree.t === 'num') return null;
  const info = { notes: [] }, v = knowEval(tree, info);
  let answer;
  const sq = /^(?:sqrt|√)\s*\(?\s*(\d+)\s*\)?$/.exec(x);
  if (sq && !v.q) {
    const s = knowSquareSplit(BigInt(sq[1]));
    answer = (s[0] === 1n ? '' : s[0]) + '√' + s[1] + ' ≈ ' + knowSig(v.f);
  } else answer = v.q ? knowShow(v.q, !/\//.test(x)) : '≈ ' + knowSig(v.f);
  return { engine: 'arithmetic', title: 'Calculation', answer, steps: v.q ? ['Exact rational arithmetic.'] : ['Decimal result, rounded to 10 significant digits.'], assumptions: info.notes };
}

// ---------- Units: factor to SI and dimension over m kg s A K mol bit rad ----------
const KNOW_BASE = ['m', 'kg', 's', 'A', 'K', 'mol', 'bit', 'rad'];
const KNOW_UNITS = {
  m: '1 m', g: '0.001 kg', s: '1 s', A: '1 A', K: '1 K', mol: '1 mol', bit: '1 bit', b: '1 bit', B: '8 bit', rad: '1 rad',
  L: '0.001 m3', l: '0.001 m3', N: '1 kg m s-2', J: '1 kg m2 s-2', W: '1 kg m2 s-3', Pa: '1 kg m-1 s-2', Hz: '1 s-1',
  V: '1 kg m2 s-3 A-1', C: '1 A s', ohm: '1 kg m2 s-3 A-2', 'Ω': '1 kg m2 s-3 A-2', eV: '1.602176634e-19 kg m2 s-2', Wh: '3600 kg m2 s-2',
  cal: '4.184 kg m2 s-2', bar: '100000 kg m-1 s-2', t: '1000 kg', min: '60 s', h: '3600 s', hr: '3600 s', day: '86400 s', week: '604800 s', year: '31557600 s',
  in: '0.0254 m', ft: '0.3048 m', yd: '0.9144 m', mi: '1609.344 m', nmi: '1852 m', au: '149597870700 m', ly: '9460730472580800 m', 'Å': '1e-10 m',
  lb: '0.45359237 kg', oz: '0.028349523125 kg', st: '6.35029318 kg', ct: '0.0002 kg', Da: '1.66053906892e-27 kg', ha: '10000 m2', acre: '4046.8564224 m2',
  gal: '0.003785411784 m3', qt: '0.000946352946 m3', pt: '0.000473176473 m3', floz: '0.0000295735295625 m3', mph: '0.44704 m s-1', kph: '5/18 m s-1', knot: '0.5144444444444444444444 m s-1',
  atm: '101325 kg m-1 s-2', psi: '6894.757293168361336722673445 kg m-1 s-2', mmHg: '133.322387415 kg m-1 s-2', torr: '133.3223684210526315789 kg m-1 s-2',
  lbf: '4.4482216152605 kg m s-2', kgf: '9.80665 kg m s-2', dyn: '0.00001 kg m s-2', hp: '745.69987158227022 kg m2 s-3', BTU: '1055.05585262 kg m2 s-2', erg: '1e-7 kg m2 s-2',
  deg: 'pi/180 rad', KiB: '8192 bit', MiB: '8388608 bit', GiB: '8589934592 bit', TiB: '8796093022208 bit',
};
const KNOW_PREFIXABLE = ['m', 'g', 's', 'A', 'K', 'mol', 'L', 'l', 'N', 'J', 'W', 'Pa', 'Hz', 'V', 'C', 'ohm', 'Ω', 'eV', 'B', 'b', 'bit', 'Wh', 'cal', 'bar', 't'];
const KNOW_PREFIX = { Y: '1e24', Z: '1e21', E: '1e18', P: '1e15', T: '1e12', G: '1e9', M: '1e6', k: '1e3', h: '1e2', da: '1e1', d: '1e-1', c: '1e-2', m: '1e-3', 'µ': '1e-6', u: '1e-6', n: '1e-9', p: '1e-12', f: '1e-15' };
const KNOW_PREFIX_WORDS = { tera: 'T', giga: 'G', mega: 'M', kilo: 'k', hecto: 'h', deci: 'd', centi: 'c', milli: 'm', micro: 'µ', nano: 'n', pico: 'p' };
const KNOW_UNIT_WORDS = {
  meter: 'm', metre: 'm', gram: 'g', gramme: 'g', second: 's', sec: 's', ampere: 'A', amp: 'A', kelvin: 'K', mole: 'mol', liter: 'L', litre: 'L', ltr: 'L',
  newton: 'N', joule: 'J', watt: 'W', pascal: 'Pa', hertz: 'Hz', volt: 'V', coulomb: 'C', electronvolt: 'eV', 'electron volt': 'eV', tonne: 't', 'metric ton': 't',
  minute: 'min', hour: 'h', day: 'day', week: 'week', year: 'year', yr: 'year', inch: 'in', foot: 'ft', feet: 'ft', yard: 'yd', mile: 'mi', 'nautical mile': 'nmi',
  pound: 'lb', lbs: 'lb', ounce: 'oz', stone: 'st', carat: 'ct', dalton: 'Da', hectare: 'ha', acre: 'acre', gallon: 'gal', quart: 'qt', pint: 'pt', 'fluid ounce': 'floz', 'fl oz': 'floz',
  calorie: 'cal', kilocalorie: 'kcal', bar: 'bar', atmosphere: 'atm', horsepower: 'hp', byte: 'B', bit: 'bit', radian: 'rad', degree: 'deg', knot: 'knot', kn: 'knot', kmph: 'kph',
  'light year': 'ly', 'light-year': 'ly', 'astronomical unit': 'au', angstrom: 'Å', ohm: 'ohm', bytes: 'B', bits: 'bit', kb: 'kB', gb: 'GB', tb: 'TB', mb: 'MB',
  km: 'km', kg: 'kg', cm: 'cm', mm: 'mm', mg: 'mg', ml: 'mL', kw: 'kW', kwh: 'kWh', kj: 'kJ', kpa: 'kPa', hz: 'Hz', khz: 'kHz', mhz: 'MHz', ghz: 'GHz', ms: 'ms', ns: 'ns', us: 'µs', nm: 'nm',
};
const KNOW_TEMPS = { k: ['0', '1', 'K'], kelvin: ['0', '1', 'K'], c: ['273.15', '1', '°C'], '°c': ['273.15', '1', '°C'], celsius: ['273.15', '1', '°C'], degc: ['273.15', '1', '°C'], 'degrees celsius': ['273.15', '1', '°C'], centigrade: ['273.15', '1', '°C'],
  f: ['459.67', '5/9', '°F'], '°f': ['459.67', '5/9', '°F'], fahrenheit: ['459.67', '5/9', '°F'], degf: ['459.67', '5/9', '°F'], 'degrees fahrenheit': ['459.67', '5/9', '°F'], rankine: ['0', '5/9', '°R'] };
function knowUnitEntry(def) {
  const parts = def.split(' '), dim = KNOW_BASE.map(() => 0);
  let q = null, f;
  if (parts[0] === 'pi/180') f = Math.PI / 180; else { q = knowParseNum(parts[0]); f = knowNum(q); }
  for (const p of parts.slice(1)) { const m = /^([a-zA-Z]+)(-?\d*)$/.exec(p); dim[KNOW_BASE.indexOf(m[1])] += m[2] ? Number(m[2]) : 1; }
  return { q, f, dim };
}
function knowUnitName(w, symbolOnly) {
  w = w.trim();
  if (!w) return null;
  if (w === 'kcal') return knowScale(knowUnitEntry(KNOW_UNITS.cal), '1000');
  if (KNOW_UNITS[w]) return knowUnitEntry(KNOW_UNITS[w]);
  const lower = w.toLowerCase();
  if (!symbolOnly) for (const cand of [lower, lower.replace(/es$/, ''), lower.replace(/s$/, '')]) {
    if (KNOW_UNIT_WORDS[cand]) return knowUnitName(KNOW_UNIT_WORDS[cand], true);
    for (const p in KNOW_PREFIX_WORDS) if (cand.startsWith(p) && KNOW_UNIT_WORDS[cand.slice(p.length)]) {
      const base = KNOW_UNIT_WORDS[cand.slice(p.length)];
      if (KNOW_PREFIXABLE.indexOf(base) >= 0) return knowUnitName(KNOW_PREFIX_WORDS[p] + base, true);
    }
  }
  for (const p of ['da'].concat(Object.keys(KNOW_PREFIX))) {
    if (w.length > p.length && w.startsWith(p) && KNOW_PREFIXABLE.indexOf(w.slice(p.length)) >= 0) return knowScale(knowUnitEntry(KNOW_UNITS[w.slice(p.length)]), KNOW_PREFIX[p]);
  }
  return null;
}
function knowScale(u, factor) { const k = knowParseNum(factor); return { q: u.q ? knowMul(u.q, k) : null, f: u.f * knowNum(k), dim: u.dim }; }
// Unit expressions: names joined by * · / or "per", with powers (m^2, m2, s-2, ², "square", "cubic").
function knowUnit(text) {
  let t = text.trim().replace(/\bper\b/g, '/').replace(/²/g, '^2').replace(/³/g, '^3').replace(/\s*([/*·])\s*/g, '$1');
  if (!t || t.length > 40) return null;
  let q = KNOW_1, f = 1, dim = KNOW_BASE.map(() => 0), den = false;
  for (const tok of t.split(/([/*·])/)) {
    if (tok === '/') { if (den) return null; den = true; continue; }
    if (tok === '*' || tok === '·') continue;
    let m = /^(?:(square|sq\.?|cubic|cu\.?)\s+)?(.+?)(?:\^?(-?\d))?$/.exec(tok.trim());
    if (!m) return null;
    let u = knowUnitName(m[2]), pw = m[3] ? Number(m[3]) : 1;
    if (!u && m[3]) { u = knowUnitName(m[2] + m[3]); pw = 1; }
    if (!u) return null;
    if (m[1]) pw *= /^c/.test(m[1]) ? 3 : 2;
    if (den) pw = -pw;
    q = q && u.q ? knowMul(q, knowPowQ(u.q, pw)) : null;
    f *= Math.pow(u.f, pw);
    u.dim.forEach((d, i) => { dim[i] += d * pw; });
  }
  return { q, f, dim };
}
function knowTemp(w) { const t = KNOW_TEMPS[w.trim().toLowerCase().replace(/^degrees? /, 'degrees ').replace(/^degrees (k|c|f)$/, '$1')]; return t ? { off: knowParseNum(t[0]), fac: knowParseNum(t[1]), name: t[2] } : null; }
function knowUnitValue(x, u) { return u.q && x ? knowMul(x, u.q) : null; }
function knowConvert(o, l) {
  let m = /^(?:convert\s+)?([+-]?\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?|\d+\/\d+)\s*(.+)$/i.exec(o), x, rest, flip = false;
  if (m) { x = m[1]; rest = m[2]; }
  else if ((m = /^how many (.+?) (?:are |is )?(?:there )?in (?:a |an |one )?([+-]?\d[\d,]*(?:\.\d+)?)?\s*(.+)$/i.exec(o))) { x = m[2] || '1'; rest = m[3] + ' to ' + m[1]; flip = true; }
  else return null;
  const value = knowParseNum(x);
  if (!value) return null;
  const results = [], seps = /\s+(?:to|in|into|as|=)\s+/g;
  let s;
  while ((s = seps.exec(rest))) {
    const a = rest.slice(0, s.index), b = rest.slice(s.index + s[0].length);
    const ta = knowTemp(a), tb = knowTemp(b);
    if (ta && tb) {
      const kelvin = knowMul(knowAdd(value, ta.off), ta.fac), r = knowSub(knowDiv(kelvin, tb.fac), tb.off);
      results.push({ answer: knowShow(r, true), unit: tb.name, step: x + ' ' + ta.name + ' = ' + knowShow(kelvin, true) + ' K.' });
      continue;
    }
    const ua = knowUnit(a), ub = knowUnit(b);
    if (!ua || !ub || ua.dim.join() !== ub.dim.join()) continue;
    const exact = ua.q && ub.q ? knowDiv(knowMul(value, ua.q), ub.q) : null;
    results.push({ answer: exact ? knowShow(exact, true) : knowSig(knowNum(value) * ua.f / ub.f), unit: b.trim(), step: '1 ' + a.trim() + ' = ' + (ua.q && ub.q ? knowShow(knowDiv(ua.q, ub.q), true) : knowSig(ua.f / ub.f)) + ' ' + b.trim() + '.' });
  }
  if (!results.length || results.some(r => r.answer !== results[0].answer || r.unit !== results[0].unit)) return null;
  const r = results[0], notes = [];
  const all = (rest + ' ').toLowerCase();
  if (/\bgal|\bqt\b|\bpt\b|fl ?oz|quart|pint/.test(all)) notes.push('US liquid measures.');
  if (/\b(?:year|yr)s?\b/.test(all)) notes.push('A year is the Julian year of 365.25 days.');
  if (/\b[kmgtp]b\b|bytes?\b|\b[kmgtp]b(?:\/|$)/i.test(all)) notes.push('kB, MB, GB are decimal (1000-based); KiB, MiB, GiB are 1024-based.');
  if (/\bcal|calorie/.test(all)) notes.push('Thermochemical calorie, 4.184 J.');
  if (/\bton\b/.test(all)) return null;
  return { engine: 'units', title: 'Unit conversion', answer: r.answer + ' ' + r.unit, unit: r.unit, steps: [r.step], assumptions: notes };
}

// ---------- Physics: formulas with quantities recognised by their units, and constants ----------
const KNOW_LAWS = [
  ['force', /\b(?:net )?force\b/, 'F = m·a', { m: 'kg', a: 'm s-2' }, 'm*a', 'N'],
  ['weight', /\bweight\b/, 'W = m·g', { m: 'kg' }, 'm*9.80665', 'N', 'Standard gravity g = 9.80665 m/s².'],
  ['kinetic energy', /\bkinetic energy\b/, 'KE = ½·m·v²', { m: 'kg', v: 'm s-1' }, 'm*v^2/2', 'J'],
  ['potential energy', /\bpotential energy\b/, 'PE = m·g·h', { m: 'kg', h: 'm' }, 'm*9.80665*h', 'J', 'Standard gravity g = 9.80665 m/s², near the Earth\'s surface.'],
  ['momentum', /\bmomentum\b/, 'p = m·v', { m: 'kg', v: 'm s-1' }, 'm*v', 'kg·m/s'],
  ['work', /\bwork(?: done)?\b/, 'W = F·d', { f: 'kg m s-2', d: 'm' }, 'f*d', 'J', 'Force along the displacement.'],
  ['power', /\bpower\b/, 'P = E/t', { w: 'kg m2 s-2', t: 's' }, 'w/t', 'W'],
  ['power', /\bpower\b/, 'P = V·I', { u: 'kg m2 s-3 A-1', i: 'A' }, 'u*i', 'W'],
  ['pressure', /\bpressure\b/, 'p = F/A', { f: 'kg m s-2', k: 'm2' }, 'f/k', 'Pa'],
  ['density', /\bdensity\b/, 'ρ = m/V', { m: 'kg', n: 'm3' }, 'm/n', 'kg/m³'],
  ['speed', /\b(?:average )?(?:speed|velocity)\b/, 'v = d/t', { d: 'm', t: 's' }, 'd/t', 'm/s'],
  ['acceleration', /\bacceleration\b/, 'a = Δv/t', { v: 'm s-1', t: 's' }, 'v/t', 'm/s²', 'Uniform acceleration; the speed is the change in speed.'],
  ['distance', /\bdistance\b|\bhow far\b/, 'd = v·t', { v: 'm s-1', t: 's' }, 'v*t', 'm', 'Constant speed.'],
  ['time', /\btime\b|\bhow long\b/, 't = d/v', { d: 'm', v: 'm s-1' }, 'd/v', 's', 'Constant speed.'],
  ['voltage', /\bvoltage\b|\bpotential difference\b/, 'V = I·R', { i: 'A', r: 'kg m2 s-3 A-2' }, 'i*r', 'V'],
  ['current', /\bcurrent\b/, 'I = V/R', { u: 'kg m2 s-3 A-1', r: 'kg m2 s-3 A-2' }, 'u/r', 'A'],
  ['resistance', /\bresistance\b/, 'R = V/I', { u: 'kg m2 s-3 A-1', i: 'A' }, 'u/i', 'Ω'],
  ['frequency', /\bfrequency\b/, 'f = c/λ', { l: 'm' }, '299792458/l', 'Hz', 'Light in vacuum.'],
  ['photon energy', /\bphoton\b.*\benergy\b|\benergy\b.*\bphoton\b/, 'E = h·c/λ', { l: 'm' }, '6.62607015e-34*299792458/l', 'J'],
];
function knowQuantities(o) {
  const out = [], re = /(?:^|[\s(=:,])(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*/gi;
  let m;
  while ((m = re.exec(o))) {
    const words = o.slice(m.index + m[0].length).split(/\s+/);
    for (let k = Math.min(3, words.length); k >= 1; k--) {
      const cand = words.slice(0, k).join(' ').replace(/[,.;?!)]+$/, '');
      const u = knowUnit(cand);
      if (u) { const q = knowParseNum(m[1]); out.push({ v: u.q ? knowV(knowMul(q, u.q)) : knowVF(knowNum(q) * u.f), dim: u.dim.join(), text: m[1] + ' ' + cand }); break; }
    }
  }
  return out;
}
function knowLaws(o, l) {
  const qs = knowQuantities(o), hits = [];
  if (!qs.length) return null;
  for (const [name, re, formula, slots, expr, unit, note] of KNOW_LAWS) {
    if (!re.test(l)) continue;
    const keys = Object.keys(slots);
    if (keys.length !== qs.length) continue;
    const env = {}, used = [];
    for (const k of keys) {
      const dim = knowUnitEntry('1 ' + slots[k]).dim.join(), i = qs.findIndex((q, j) => used.indexOf(j) < 0 && q.dim === dim);
      if (i < 0) break;
      used.push(i); env[k] = qs[i].v;
    }
    if (used.length !== keys.length) continue;
    const v = knowEval(knowValue(expr, 'abcdfhiklmnrtuvw'), { notes: [], env });
    if (v.q && v.q[0] < 0n && !/force|momentum|work/.test(name)) continue;
    hits.push({ engine: 'physics', title: name.charAt(0).toUpperCase() + name.slice(1), answer: (v.q ? knowShow(v.q, true) : knowSig(v.f)) + ' ' + unit, unit, steps: [formula + ' with ' + qs.map(q => q.text).join(', ') + ' (converted to SI units).'], assumptions: note ? [note] : [] });
  }
  return hits.length === 1 ? hits[0] : null;
}
const KNOW_CONSTANTS = [
  [/^(?:the )?speed of light(?: in (?:a )?vacuum)?$/, 'Speed of light in vacuum', '299792458', 'm/s', 'Exact, by the definition of the metre.'],
  [/^(?:the )?(?:acceleration due to gravity|gravitational acceleration|standard gravity|value of g|g on earth)$/, 'Standard acceleration of gravity', '9.80665', 'm/s²', 'Exact by definition; the real value varies from about 9.78 to 9.83 m/s² over the Earth.'],
  [/^(?:the )?(?:universal |newtonian )?(?:gravitational constant|constant of gravitation|value of big g)$/, 'Newtonian constant of gravitation', '6.67430×10^-11', 'm³/(kg·s²)', 'Standard uncertainty 0.00015×10^-11.'],
  [/^(?:the )?planck(?:'s)? constant$/, 'Planck constant', '6.62607015×10^-34', 'J·s', 'Exact (SI definition).'],
  [/^(?:the )?boltzmann(?:'s)? constant$/, 'Boltzmann constant', '1.380649×10^-23', 'J/K', 'Exact (SI definition).'],
  [/^(?:the )?avogadro(?:'s)? (?:number|constant)$/, 'Avogadro constant', '6.02214076×10^23', 'mol⁻¹', 'Exact (SI definition).'],
  [/^(?:the )?(?:elementary charge|charge (?:of|on) (?:a|the) proton)$/, 'Elementary charge', '1.602176634×10^-19', 'C', 'Exact (SI definition).'],
  [/^(?:the )?charge (?:of|on) (?:an|the) electron$/, 'Charge of the electron', '-1.602176634×10^-19', 'C', 'Exact (SI definition).'],
  [/^(?:the )?(?:mass of (?:an|the) electron|electron(?:'s)? mass)$/, 'Electron mass', '9.1093837139×10^-31', 'kg', 'Standard uncertainty 0.0000000028×10^-31.'],
  [/^(?:the )?(?:mass of (?:a|the) proton|proton(?:'s)? mass)$/, 'Proton mass', '1.67262192595×10^-27', 'kg', 'Standard uncertainty 0.00000000052×10^-27.'],
  [/^(?:the )?(?:mass of (?:a|the) neutron|neutron(?:'s)? mass)$/, 'Neutron mass', '1.67492750056×10^-27', 'kg', 'Standard uncertainty 0.00000000085×10^-27.'],
  [/^(?:the )?(?:atomic mass unit|dalton|unified atomic mass unit)$/, 'Atomic mass constant', '1.66053906892×10^-27', 'kg', 'Standard uncertainty 0.00000000052×10^-27.'],
  [/^(?:the )?(?:universal |ideal |molar )?gas constant$/, 'Molar gas constant', '8.31446261815324', 'J/(mol·K)', 'Exact: Avogadro constant × Boltzmann constant.'],
  [/^(?:the )?faraday(?:'s)? constant$/, 'Faraday constant', '96485.3321233100184', 'C/mol', 'Exact: Avogadro constant × elementary charge.'],
  [/^(?:the )?stefan[- ]boltzmann constant$/, 'Stefan-Boltzmann constant', '5.670374419×10^-8', 'W/(m²·K⁴)', 'Exact constant, shown to 10 digits.'],
  [/^(?:the )?(?:vacuum permittivity|permittivity of (?:free space|vacuum)|electric constant)$/, 'Vacuum electric permittivity', '8.8541878188×10^-12', 'F/m', 'Standard uncertainty 0.0000000014×10^-12.'],
  [/^(?:the )?fine[- ]structure constant$/, 'Fine-structure constant', '7.2973525643×10^-3', '', 'Its inverse is 137.035999177.'],
  [/^(?:the )?bohr radius$/, 'Bohr radius', '5.29177210544×10^-11', 'm', 'Standard uncertainty 0.00000000082×10^-11.'],
  [/^(?:the )?(?:standard atmospher(?:e|ic pressure)|atmospheric pressure at sea level)$/, 'Standard atmosphere', '101325', 'Pa', 'Exact by definition.'],
  [/^(?:the )?absolute zero$/, 'Absolute zero', '0 K = -273.15', '°C', 'Exact by the definition of the Celsius scale.'],
];
function knowConstants(o, l) {
  const s = l.replace(/^(?:the )?value of (?!g$|big g$)/, '');
  for (const [re, title, value, unit, note] of KNOW_CONSTANTS) if (re.test(s)) return { engine: 'constants', title, answer: value + (unit ? ' ' + unit : ''), unit: unit || null, steps: [], assumptions: [note], source: 'CODATA 2022 recommended values (NIST)', license: 'Public domain (US government work)' };
  return null;
}

// ---------- Chemistry: CIAAW 2021 abridged standard atomic weights (via periodictable 2.1.0, public domain) ----------
// Whole numbers are mass numbers of the longest-lived isotope, for elements with no standard atomic weight.
const KNOW_ELEMENTS_DATA = 'H,hydrogen,1.008|He,helium,4.002602|Li,lithium,6.94|Be,beryllium,9.0121831|B,boron,10.81|C,carbon,12.011|N,nitrogen,14.007|O,oxygen,15.999|F,fluorine,18.998403162|Ne,neon,20.1797|Na,sodium,22.98976928|Mg,magnesium,24.305|Al,aluminum,26.9815384|Si,silicon,28.085|P,phosphorus,30.973761998|S,sulfur,32.06|Cl,chlorine,35.45|Ar,argon,39.95|K,potassium,39.0983|Ca,calcium,40.078|Sc,scandium,44.955907|Ti,titanium,47.867|V,vanadium,50.9415|Cr,chromium,51.9961|Mn,manganese,54.938043|Fe,iron,55.845|Co,cobalt,58.933194|Ni,nickel,58.6934|Cu,copper,63.546|Zn,zinc,65.38|Ga,gallium,69.723|Ge,germanium,72.63|As,arsenic,74.921595|Se,selenium,78.971|Br,bromine,79.904|Kr,krypton,83.798|Rb,rubidium,85.4678|Sr,strontium,87.62|Y,yttrium,88.905838|Zr,zirconium,91.224|Nb,niobium,92.90637|Mo,molybdenum,95.95|Tc,technetium,98|Ru,ruthenium,101.07|Rh,rhodium,102.90549|Pd,palladium,106.42|Ag,silver,107.8682|Cd,cadmium,112.414|In,indium,114.818|Sn,tin,118.71|Sb,antimony,121.76|Te,tellurium,127.6|I,iodine,126.90447|Xe,xenon,131.293|Cs,cesium,132.90545196|Ba,barium,137.327|La,lanthanum,138.90547|Ce,cerium,140.116|Pr,praseodymium,140.90766|Nd,neodymium,144.242|Pm,promethium,145|Sm,samarium,150.36|Eu,europium,151.964|Gd,gadolinium,157.25|Tb,terbium,158.925354|Dy,dysprosium,162.5|Ho,holmium,164.930329|Er,erbium,167.259|Tm,thulium,168.934219|Yb,ytterbium,173.045|Lu,lutetium,174.9668|Hf,hafnium,178.486|Ta,tantalum,180.94788|W,tungsten,183.84|Re,rhenium,186.207|Os,osmium,190.23|Ir,iridium,192.217|Pt,platinum,195.084|Au,gold,196.96657|Hg,mercury,200.592|Tl,thallium,204.38|Pb,lead,207.2|Bi,bismuth,208.9804|Po,polonium,209|At,astatine,210|Rn,radon,222|Fr,francium,223|Ra,radium,226|Ac,actinium,227|Th,thorium,232.0377|Pa,protactinium,231.03588|U,uranium,238.02891|Np,neptunium,237|Pu,plutonium,244|Am,americium,243|Cm,curium,247|Bk,berkelium,247|Cf,californium,251|Es,einsteinium,252|Fm,fermium,257|Md,mendelevium,258|No,nobelium,259|Lr,lawrencium,262|Rf,rutherfordium,261|Db,dubnium,262|Sg,seaborgium,266|Bh,bohrium,264|Hs,hassium,277|Mt,meitnerium,268|Ds,darmstadtium,281|Rg,roentgenium,272|Cn,copernicium,285|Nh,nihonium,286|Fl,flerovium,289|Mc,moscovium,289|Lv,livermorium,293|Ts,tennessine,294|Og,oganesson,294';
let knowElementList = null;
function knowElements() {
  if (!knowElementList) knowElementList = KNOW_ELEMENTS_DATA.split('|').map((r, i) => { const p = r.split(','); return { z: i + 1, sym: p[0], name: p[1], mass: Number(p[2]), whole: p[2].indexOf('.') < 0 }; });
  return knowElementList;
}
function knowElement(s) { s = s.trim(); return knowElements().find(e => e.sym === s || e.name === s.toLowerCase() || (e.name === 'aluminum' && s.toLowerCase() === 'aluminium') || (e.name === 'cesium' && s.toLowerCase() === 'caesium') || (e.name === 'sulfur' && s.toLowerCase() === 'sulphur')) || null; }
function knowFormula(f) {
  f = f.replace(/\s+/g, '').replace(/\((?:aq|s|l|g)\)$/, '');
  const total = new Map();
  for (const part of f.split(/[·•∙*]|\.(?=\d*[A-Z(])/)) {
    const lead = /^(\d*)(.+)$/.exec(part);
    if (!lead) throw knowErr('formula');
    const mult = lead[1] ? Number(lead[1]) : 1, body = lead[2];
    let i = 0;
    const group = () => {
      const g = new Map();
      while (i < body.length && body[i] !== ')' && body[i] !== ']') {
        let sub;
        if (body[i] === '(' || body[i] === '[') { i++; sub = group(); if (body[i] !== ')' && body[i] !== ']') throw knowErr('formula'); i++; }
        else { const m = /^[A-Z][a-z]?/.exec(body.slice(i)); if (!m || !knowElements().some(e => e.sym === m[0])) throw knowErr('element'); i += m[0].length; sub = new Map([[m[0], 1]]); }
        const n = /^\d*/.exec(body.slice(i))[0]; i += n.length;
        const k = n ? Number(n) : 1;
        if (k < 1 || k > 1000) throw knowErr('count');
        for (const [e, c] of sub) g.set(e, (g.get(e) || 0) + c * k);
      }
      return g;
    };
    const g = group();
    if (i !== body.length) throw knowErr('formula');
    for (const [e, c] of g) total.set(e, (total.get(e) || 0) + c * mult);
  }
  if (!total.size) throw knowErr('formula');
  return total;
}
function knowMolar(f) {
  const els = knowFormula(f), parts = [];
  let sum = 0, whole = false;
  for (const [sym, n] of els) { const e = knowElement(sym); sum += e.mass * n; whole = whole || e.whole; parts.push(n + ' × ' + sym + ' ' + e.mass); }
  return { sum, parts, whole };
}
const KNOW_CHEM_SRC = { source: 'CIAAW 2021 abridged standard atomic weights, via the periodictable package 2.1.0', license: 'Public domain' };
function knowChemistry(o, l) {
  let m;
  const s = o.replace(/^(?:what is|what's|find|calculate|determine)\s+(?:the\s+)?/i, '');
  if ((m = /^(?:molar mass|molecular (?:weight|mass)|formula (?:weight|mass)|gram molecular mass|mass of (?:one|1) mole)(?: of)?\s+([A-Za-z0-9()[\]·.*]+)$/i.exec(s))) {
    const r = knowMolar(m[1]);
    return Object.assign({ engine: 'chemistry', title: 'Molar mass of ' + m[1], answer: r.sum.toFixed(3) + ' g/mol', unit: 'g/mol', steps: [r.parts.join(' + ') + '.'], assumptions: r.whole ? ['Contains an element with no standard atomic weight; its longest-lived isotope\'s mass number is used.'] : [] }, KNOW_CHEM_SRC);
  }
  if ((m = /^how many moles (?:are )?(?:in|of|there are in) (\d+(?:\.\d+)?)\s*(g|grams?|kg|kilograms?) (?:of )?([A-Za-z0-9()[\]·.]+)$/i.exec(s))) {
    const r = knowMolar(m[3]), grams = Number(m[1]) * (/^k/i.test(m[2]) ? 1000 : 1);
    return Object.assign({ engine: 'chemistry', title: 'Amount of substance', answer: knowSig(grams / r.sum, 6) + ' mol', unit: 'mol', steps: ['n = m / M = ' + grams + ' g / ' + r.sum.toFixed(3) + ' g/mol.'] }, KNOW_CHEM_SRC);
  }
  if ((m = /^mass of (\d+(?:\.\d+)?) (?:mol|moles?) (?:of )?([A-Za-z0-9()[\]·.]+)$/i.exec(s))) {
    const r = knowMolar(m[2]);
    return Object.assign({ engine: 'chemistry', title: 'Mass', answer: knowSig(Number(m[1]) * r.sum, 7) + ' g', unit: 'g', steps: ['m = n × M = ' + m[1] + ' mol × ' + r.sum.toFixed(3) + ' g/mol.'] }, KNOW_CHEM_SRC);
  }
  if ((m = /^(atomic number|atomic mass|atomic weight|symbol|chemical symbol) (?:of|for) ([A-Za-z]+)$/i.exec(s)) || (m = /^(?:which |what )?element (?:has |with )?(?:atomic number |number |z ?= ?)?(\d{1,3})$/i.exec(s))) {
    const e = m.length === 2 ? knowElements()[Number(m[1]) - 1] : knowElement(m[2]);
    if (!e) return null;
    return Object.assign({ engine: 'chemistry', title: 'Element ' + e.name, answer: e.name.charAt(0).toUpperCase() + e.name.slice(1) + ' (' + e.sym + '): atomic number ' + e.z + ', ' + (e.whole ? 'mass number of its longest-lived isotope ' : 'standard atomic weight ') + e.mass, steps: [] }, KNOW_CHEM_SRC);
  }
  if ((m = /^(?:balance\s*(?:the\s+)?(?:chemical\s+)?(?:equation)?\s*:?\s*)(.+?)\s*(?:->|→|⟶|=>|=)\s*(.+)$/i.exec(o)) || (m = /^(.+?)\s*(?:->|→|⟶|=>)\s*(.+)$/.exec(o))) {
    const side = t => t.split(/\s+\+\s+|\+(?=[A-Z(\d])/).map(x => x.trim().replace(/^\d+\s*/, '').replace(/\((?:aq|s|l|g)\)$/, ''));
    const L = side(m[1]), R = side(m[2]), species = L.concat(R);
    if (species.length < 2 || species.length > 10 || species.some(x => /[+-]$|\^/.test(x) || !x)) return null;
    const maps = species.map(knowFormula), els = [];
    for (const mp of maps) for (const e of mp.keys()) if (els.indexOf(e) < 0) els.push(e);
    const rows = els.map(e => maps.map((mp, j) => knowQ((j < L.length ? 1 : -1) * (mp.get(e) || 0))));
    const n = species.length, R2 = knowRref(rows, n);
    if (n - R2.rank !== 1) return null;
    const piv = R2.m.slice(0, R2.rank).map(r => r.findIndex(x => x[0] !== 0n));
    const free = [...Array(n).keys()].find(j => piv.indexOf(j) < 0);
    let coef = new Array(n).fill(KNOW_0);
    coef[free] = KNOW_1;
    piv.forEach((c, i) => { coef[c] = knowNeg(R2.m[i][free]); });
    let lcm = 1n;
    for (const c of coef) lcm = lcm / knowGcd(lcm, c[1]) * c[1];
    let ints = coef.map(c => c[0] * (lcm / c[1]));
    if (ints.every(x => x < 0n)) ints = ints.map(x => -x);
    if (ints.some(x => x <= 0n)) return null;
    const g = ints.reduce(knowGcd);
    ints = ints.map(x => x / g);
    const show = (list, off) => list.map((x, i) => (ints[i + off] === 1n ? '' : ints[i + off]) + x).join(' + ');
    return Object.assign({ engine: 'chemistry', title: 'Balanced equation', answer: show(L, 0) + ' → ' + show(R, L.length), steps: ['Atom balance for ' + els.join(', ') + ' solved as a linear system; smallest whole-number coefficients.'] }, KNOW_CHEM_SRC, { source: KNOW_SRC, license: KNOW_SELF });
  }
  return null;
}

// ---------- Finance ----------
function knowMoney(s) {
  const m = /^(?:rs\.?|inr|₹|\$|usd|€|eur)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr|k|thousand|million|mn|billion|bn)?$/i.exec(s.trim());
  if (!m) return null;
  const k = { lakh: '100000', lakhs: '100000', lac: '100000', lacs: '100000', crore: '10000000', crores: '10000000', cr: '10000000', k: '1000', thousand: '1000', million: '1000000', mn: '1000000', billion: '1000000000', bn: '1000000000' }[(m[2] || '').toLowerCase()] || '1';
  return knowMul(knowParseNum(m[1]), knowParseNum(k));
}
function knowFinance(o, l) {
  const RATE = '(\\d+(?:\\.\\d+)?)\\s*(?:%|percent)(?:\\s*(?:per annum|p\\.?\\s?a\\.?|per year|a year|annually|annual|yearly|interest))?';
  const TIME = '(\\d+(?:\\.\\d+)?)\\s*(years?|yrs?|months?)';
  const head = '^(?:the\\s+)?';
  const years = (n, u) => /^m/.test(u) ? knowDiv(knowParseNum(n), [12n, 1n]) : knowParseNum(n);
  let m = new RegExp(head + '(simple|compound) interest (?:on|for) (.+?) (?:at|@) ' + RATE + ' (?:for|over) ' + TIME + '(?:,? compounded (annually|yearly|semi-?annually|half-?yearly|quarterly|monthly|daily))?$').exec(l);
  if (m) {
    const P = knowMoney(m[2]); if (!P) return null;
    const r = knowDiv(knowParseNum(m[3]), [100n, 1n]), t = years(m[4], m[5]);
    if (m[1] === 'simple') {
      const I = knowMul(knowMul(P, r), t);
      return { engine: 'finance', title: 'Simple interest', answer: 'Interest ' + knowRound(I[0], I[1], 2) + ', amount ' + knowRound(knowAdd(P, I)[0], knowAdd(P, I)[1], 2), steps: ['I = P × r × t = ' + knowFrac(P) + ' × ' + m[3] + '% × ' + knowFrac(t) + ' years.'] };
    }
    const per = { annually: 1, yearly: 1, semiannually: 2, 'semi-annually': 2, halfyearly: 2, 'half-yearly': 2, quarterly: 4, monthly: 12, daily: 365 }[m[6] || 'annually'];
    const nt = knowMul(t, [BigInt(per), 1n]);
    if (nt[1] !== 1n || nt[0] > 36500n) return null;
    const base = knowAdd(KNOW_1, knowDiv(r, [BigInt(per), 1n])), k = nt[0];
    const num = P[0] * base[0] ** k, den = P[1] * base[1] ** k;
    return { engine: 'finance', title: 'Compound interest', answer: 'Amount ' + knowRound(num, den, 2) + ', interest ' + knowRound(num - P[0] * den / P[1], den, 2), steps: ['A = P(1 + r/n)^(n·t) with n = ' + per + ' and n·t = ' + k + '.'], assumptions: m[6] ? [] : ['Compounded annually.'] };
  }
  m = new RegExp(head + '(?:emi|monthly (?:payment|instal+ment)|loan payment) (?:on|for|of) (?:an? )?(?:(?:home |car |personal )?loan (?:of )?)?(.+?)(?: loan)? (?:at|@) ' + RATE + ' (?:for|over) ' + TIME + '$').exec(l);
  if (m) {
    const P = knowMoney(m[1]); if (!P) return null;
    const R = knowParseNum(m[2]), months = knowMul(years(m[3], m[4]), [12n, 1n]);
    if (months[1] !== 1n || months[0] < 1n || months[0] > 1200n) return null;
    const n = months[0];
    if (R[0] === 0n) { const e = knowDiv(P, [n, 1n]); return { engine: 'finance', title: 'Monthly instalment', answer: knowRound(e[0], e[1], 2) + ' per month', steps: ['No interest: P / n.'] }; }
    const Y = 1200n * R[1], X = Y + R[0], Xn = X ** n, Yn = Y ** n;
    const num = P[0] * R[0] * Xn, den = P[1] * Y * (Xn - Yn);
    const totalNum = num * n;
    return { engine: 'finance', title: 'Monthly instalment (EMI)', answer: knowRound(num, den, 2) + ' per month for ' + n + ' months', steps: ['EMI = P·r·(1 + r)^n / ((1 + r)^n - 1) with r = ' + knowFrac(R) + '%/12 per month and n = ' + n + '.', 'Total paid ' + knowRound(totalNum, den, 2) + ', total interest ' + knowRound(totalNum - P[0] * den / P[1], den, 2) + '.'], assumptions: ['Reducing balance, fixed rate, payments at the end of each month.'] };
  }
  return null;
}

// ---------- Dates (proleptic Gregorian calendar) ----------
const KNOW_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const KNOW_DAYS = ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday'];
function knowDayNumber(y, m, d) { y -= m <= 2 ? 1 : 0; const era = Math.floor(y / 400), yoe = y - era * 400, doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1, doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; return era * 146097 + doe - 719468; }
function knowFromDayNumber(z) { z += 719468; const era = Math.floor(z / 146097), doe = z - era * 146097, yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365), doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153), d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp + (mp < 10 ? 3 : -9); return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d]; }
function knowMonth(w) { const i = KNOW_MONTHS.findIndex(x => x === w || (w.length >= 3 && x.startsWith(w.replace(/\.$/, '')))); return i < 0 ? null : i + 1; }
function knowDate(s) {
  s = s.trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  let y, mo, d, m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z.]+) (\d{1,4})$/.exec(s))) { d = +m[1]; mo = knowMonth(m[2]); y = +m[3]; }
  else if ((m = /^([a-z.]+) (\d{1,2})(?:st|nd|rd|th)? (\d{1,4})$/.exec(s))) { mo = knowMonth(m[1]); d = +m[2]; y = +m[3]; }
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) { const a = +m[1], b = +m[2]; if (a > 12 || a === b) { d = a; mo = b; } else if (b > 12) { d = b; mo = a; } else return null; y = +m[3]; }
  else return null;
  if (!mo || y < 1 || y > 9999 || mo > 12 || d < 1) return null;
  const n = knowDayNumber(y, mo, d), back = knowFromDayNumber(n);
  return back[2] === d && back[1] === mo ? n : null;
}
function knowDateText(n) { const [y, m, d] = knowFromDayNumber(n); return KNOW_DAYS[((n % 7) + 7) % 7] + ', ' + d + ' ' + KNOW_MONTHS[m - 1].charAt(0).toUpperCase() + KNOW_MONTHS[m - 1].slice(1) + ' ' + y; }
function knowDates(o, l) {
  let m;
  const res = (title, answer, steps) => ({ engine: 'dates', title, answer, steps: steps || [], assumptions: ['Gregorian calendar, extended backwards before 1582.'] });
  if ((m = /^(?:how many days (?:are there )?|number of days |days )(?:between|from) (.+?) (?:and|to|until|till) (.+)$/.exec(l))) {
    const a = knowDate(m[1]), b = knowDate(m[2]);
    if (a === null || b === null) return null;
    const diff = Math.abs(b - a);
    return res('Days between dates', diff + ' days', [Math.floor(diff / 7) + ' weeks and ' + (diff % 7) + ' days; the end date is not counted.']);
  }
  if ((m = /^(?:what|which) day (?:of the week )?(?:is|was|will be|falls on) (.+)$|^day of (?:the )?week (?:for|of|on) (.+)$/.exec(l))) {
    const n = knowDate(m[1] || m[2]);
    return n === null ? null : res('Day of the week', knowDateText(n));
  }
  if ((m = /^(?:what (?:is the )?date (?:is |will it be |was it )?)?(\d{1,6}) (days?|weeks?) (after|from|before) (.+)$/.exec(l)) || (m = /^(.+?) (plus|\+|minus|-) (\d{1,6}) (days?|weeks?)$/.exec(l))) {
    const fwd = m[2] === 'plus' || m[2] === '+' || m[2] === 'minus' || m[2] === '-';
    const k = Number(fwd ? m[3] : m[1]) * (/^w/.test(fwd ? m[4] : m[2]) ? 7 : 1), n = knowDate(fwd ? m[1] : m[4]);
    if (n === null) return null;
    const sign = (fwd ? /plus|\+/.test(m[2]) : m[3] !== 'before') ? 1 : -1;
    const r = n + sign * k, y = knowFromDayNumber(r)[0];
    return y < 1 || y > 9999 ? null : res('Date arithmetic', knowDateText(r));
  }
  return null;
}

// ---------- Entry points ----------
function knowHindi(s) {
  if (!/[\u0900-\u097F]/.test(s)) return s;
  return s.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
    .replace(/^\s*(?:हल करो|हल करें|हल कीजिए)\s*:?\s*/, 'solve ')
    .replace(/\s*(?:कितना होता है|कितना है|कितने होते हैं|क्या होगा|क्या है|बताओ|बताइए|ज्ञात करें|ज्ञात कीजिए|हल करो|हल करें)\s*$/, '')
    .replace(/(\S+)\s*का\s*(\S+)\s*(?:प्रतिशत|%)/g, '$2% of $1').replace(/(\S+)\s*का\s*वर्गमूल/g, 'sqrt($1)')
    .replace(/(\S+)\s*का\s*घनमूल/g, 'cbrt($1)').replace(/(\S+)\s*का\s*वर्ग/g, '($1)^2').replace(/(\S+)\s*का\s*घन/g, '($1)^3')
    .replace(/\s*(?:जोड़|जमा|धन|प्लस)\s*/g, ' + ').replace(/\s*(?:घटा|ऋण|माइनस)\s*/g, ' - ').replace(/\s*(?:गुणा|गुणे)\s*/g, ' * ').replace(/\s*(?:भाग)\s*/g, ' / ')
    .replace(/\s*प्रतिशत\s*/g, '% ').trim();
}
const KNOW_ENGINES = [knowDates, knowFinance, knowPercent, knowChemistry, knowConvert, knowLaws, knowConstants, knowNumberTheory, knowCombinatorics, knowStats, knowMatrices, knowCalculus, knowAlgebra, knowArithmetic];
export function knowSolve(text) {
  try {
    if (typeof text !== 'string' || !text.trim() || text.length > KNOW_MAX) return null;
    let o = knowHindi(text).replace(/\s+/g, ' ').trim().replace(/\s*[?।]+$/, '').replace(/([^\d\s)])\s*!+$/, '$1').replace(/([^\d\s])\.$/, '$1').trim();
    o = o.replace(/^(?:please |pls |kindly )?(?:can you |could you )?(?:tell me |show me )?/i, '')
      .replace(/^(?:what is|what's|whats|what are|calculate|compute|determine|work out|find out|give me)\s+(?:the\s+)?(?:value of\s+)?/i, '').trim();
    if (!o) return null;
    const l = o.toLowerCase(), start = Date.now();
    for (const engine of KNOW_ENGINES) {
      if (Date.now() - start > 40) return null;
      let r = null;
      try { r = engine(o, l); } catch (e) { r = null; }
      if (r) return { engine: r.engine, title: r.title, answer: r.answer, steps: (r.steps || []).filter(Boolean), unit: r.unit || null, assumptions: r.assumptions || [], source: r.source || KNOW_SRC, license: r.license || KNOW_SELF };
    }
  } catch (e) { /* never throw */ }
  return null;
}
export function knowTopic(text) {
  try {
    if (typeof text !== 'string' || text.length > KNOW_MAX) return null;
    const s = text.trim().replace(/\s*[?.!।]+$/, '').replace(/\s+/g, ' ');
    const m = /^(?:what|who) (?:is|are|was|were) (.+)$/i.exec(s) || /^(?:what's|who's|whats) (.+)$/i.exec(s) || /^(?:define|definition of|meaning of|tell me about|explain|information about|info on) (.+)$/i.exec(s) || /^(.+?) (?:क्या है|क्या हैं|कौन है|कौन था|कौन थे|क्या होता है)$/.exec(s);
    if (!m) return null;
    const t = m[1].replace(/^(?:the )?(?:meaning|definition) of /i, '').replace(/^(?:a|an|the) /i, '').trim();
    if (!t || t.length > 80 || !/[a-zA-Z\u0900-\u097F]/.test(t)) return null;
    if (/^(?:it|this|that|these|those|you|your .*|my .*|me|i|we|he|she|they|up|new|time|the time|date|the date|today|tomorrow|yesterday|now|weather|the weather)$/i.test(t)) return null;
    if (/\d/.test(t) && knowSolve(text)) return null;
    return t;
  } catch (e) { return null; }
}
