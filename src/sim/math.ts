/**
 * Sine, cosine, angles, logarithms and powers that come out the same in every browser and on every device, to the last bit.
 *
 * The JavaScript standard leaves the last digits of Math.sin, cos, atan2, log, pow (and **), hypot and cbrt to the
 * browser, and browsers do differ. One other digit sends a world another way within a few days, so the same seed would
 * give the same world only in the same browser. The functions here use nothing but + - * /, Math.sqrt and rounding,
 * which are the same everywhere, and src/sim uses them in place of those of Math (tests/math.test.ts sees to it).
 * They are good to 14 digits or more.
 *
 * The method and the constants of the polynomials are those of fdlibm:
 *   Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 *   Developed at SunPro, a Sun Microsystems, Inc. business.
 *   Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is preserved.
 */

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;
const QUARTER_PI = Math.PI / 4;
/** π/2 in two parts. The first has only 33 bits, so its multiples are exact up to MAX_ANGLE. */
const HALF_PI_HI = 1.57079632673412561417;
const HALF_PI_LO = 6.07710050650619224932e-11;
const MAX_ANGLE = 1e5;
/** ln 2 in two parts, for the same reason. */
const LN2_HI = 6.9314718036912381649e-1;
const LN2_LO = 1.90821492927058770002e-10;
/** Up to this slope a direction is nearer to the axis than to the diagonal (the tangent of π/8). */
const TAN_EIGHTH = 0.41421356237309503;

/** Every power of two there is: TWO_TO[e + E0] is 2^e, for e from -1074 to 1023. */
const TWO_TO = new Float64Array(2098);
const E0 = 1074;
for (let i = 0, p = Number.MIN_VALUE; i < TWO_TO.length; i++, p *= 2) TWO_TO[i] = p;
// a number seen as its bits, for its exponent; which half holds that depends on the device
const F = new Float64Array([1]);
const BITS = new Uint32Array(F.buffer);
const HIGH = BITS[1] === 0 ? 0 : 1;

/** x squared. */
export function sq(x: number): number {
  return x * x;
}

/** Length of the vector (x,y). */
export function hypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

/** Sine of r, for r within an eighth of a turn of 0. */
function sinNear(r: number): number {
  const z = r * r;
  return r + r * z * (-1.66666666666666324348e-1 + z * (8.33333333332248946124e-3 + z * (-1.98412698298579493134e-4 +
    z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)))));
}

/** Cosine of r, for r within an eighth of a turn of 0. */
function cosNear(r: number): number {
  const z = r * r;
  const h = 0.5 * z;
  const w = 1 - h;
  return w + (1 - w - h + z * z * (4.16666666666666019037e-2 + z * (-1.38888888888741095749e-3 + z * (2.48015872894767294178e-5 +
    z * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11))))));
}

/** Sine (quarter = 0) or cosine (quarter = 1) of the angle x: the nearest multiple of a quarter turn is taken off first. */
function wave(x: number, quarter: number): number {
  if (!(Math.abs(x) <= MAX_ANGLE)) x %= TAU;
  const q = Math.round(x / HALF_PI);
  const r = q === 0 ? x : x - q * HALF_PI_HI - q * HALF_PI_LO;
  const k = (q + quarter) & 3;
  const v = k & 1 ? cosNear(r) : sinNear(r);
  return k & 2 ? -v : v;
}

export function sin(x: number): number {
  return wave(x, 0);
}

export function cos(x: number): number {
  return wave(x, 1);
}

/** The angle of the vector (x,y), from -π to π, with the signs of zero as in Math.atan2. For finite numbers. */
export function atan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const long = ax > ay ? ax : ay;
  const short = ax > ay ? ay : ax;
  let a = 0; // the angle to the nearer axis, 0 to π/4
  if (short !== 0) {
    const diagonal = short > long * TAN_EIGHTH;
    const t = diagonal ? (short - long) / (short + long) : short / long;
    const z = t * t;
    const w = z * z;
    const odd = z * (3.33333333333329318027e-1 + w * (1.42857142725034663711e-1 + w * (9.09088713343650656196e-2 +
      w * (6.66107313738753120669e-2 + w * (4.97687799461593236017e-2 + w * 1.62858201153657823623e-2)))));
    const even = w * (-1.99999999998764832476e-1 + w * (-1.11111104054623557880e-1 + w * (-7.69187620504482999495e-2 +
      w * (-5.83357013379057348645e-2 + w * -3.65315727442169155270e-2))));
    a = t - t * (odd + even);
    if (diagonal) a += QUARTER_PI;
  }
  if (ay > ax) a = HALF_PI - a;
  if (x < 0 || (x === 0 && 1 / x < 0)) a = Math.PI - a;
  return y < 0 || (y === 0 && 1 / y < 0) ? -a : a;
}

/** Natural logarithm. */
export function log(x: number): number {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return x;
  if (x < 1e-300) return log(x * TWO_TO[E0 + 60]) - 60 * Math.LN2; // its bits are written in another way
  // x = m · 2^k, with m between √½ and √2
  F[0] = x;
  let k = (BITS[HIGH] >>> 20) - 1023;
  let m = x * TWO_TO[E0 - k];
  if (m > Math.SQRT2) {
    m *= 0.5;
    k++;
  }
  const f = m - 1;
  const h = 0.5 * f * f;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const r = w * (3.999999999940941908e-1 + w * (2.222219843214978396e-1 + w * 1.531383769920937332e-1)) +
    z * (6.666666666666735130e-1 + w * (2.857142874366239149e-1 + w * (1.818357216161805012e-1 + w * 1.479819860511658591e-1)));
  return k * LN2_HI - (h - (s * (h + r) + k * LN2_LO) - f);
}

/** e to the power x. */
function exp(x: number): number {
  if (x > 709.78) return Infinity;
  if (x < -708) return 0; // smaller than any number worth telling from 0
  const k = Math.round(x / Math.LN2);
  const hi = x - k * LN2_HI;
  const lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (1.66666666666666019037e-1 + t * (-2.77777777770155933842e-3 + t * (6.61375632143793436117e-5 +
    t * (-1.65339022054652515390e-6 + t * 4.13813679705723846039e-8))));
  const y = 1 - (lo - (r * c) / (2 - c) - hi);
  return y * TWO_TO[E0 + k - 1] * 2;
}

/** x to the power y, for x from 0 up. Some powers have a simpler exact way: x * x, x * Math.sqrt(x). */
export function pow(x: number, y: number): number {
  if (y === 0 || x === 1) return 1;
  if (!(x > 0)) return x === 0 ? (y > 0 ? 0 : Infinity) : NaN;
  return exp(y * log(x));
}

/** Cube root. */
export function cbrt(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  const a = Math.abs(x);
  const y = pow(a, 1 / 3);
  const r = y - (y - a / (y * y)) / 3; // one step of Newton's method: the last digits
  return x < 0 ? -r : r;
}
