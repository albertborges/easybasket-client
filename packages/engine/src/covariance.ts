/**
 * Covariance & Risk Model Operators for Direct-Indexing Tracking-Error Minimization.
 *
 * Supports two modes:
 *   1. Empirical Ledoit-Wolf shrunk annualized covariance from a T x N matrix of daily returns.
 *   2. Deterministic single-index factor risk model fallback using sector/ticker betas and vols.
 */

export function sectorBeta(sector: string | undefined): number {
  const s = (sector || "").toLowerCase();
  if (!s) return 1.0;
  if (s.includes("tech")) return 1.25;
  if (s.includes("communication")) return 1.05;
  if (s.includes("consumer cyclical") || s.includes("consumer discretionary")) return 1.15;
  if (s.includes("defensive") || s.includes("staples") || s.includes("utilities")) return 0.55;
  if (s.includes("health")) return 0.75;
  return 0.95;
}

export interface CovarianceOperator {
  readonly n: number;
  matVec(v: Float64Array): Float64Array;
  quadForm(v: Float64Array): number;
  toDense(): Float64Array;
}

export function buildShrunkCovariance(
  tickers: string[],
  options?: {
    returnsMatrix?: number[][];
    betas?: Record<string, number>;
    vols?: Record<string, number>;
    sectors?: Record<string, string>;
    marketVar?: number;
    shrinkageDelta?: number;
  }
): CovarianceOperator {
  const n = tickers.length;
  const marketVar = options?.marketVar ?? 0.2 ** 2;
  const shrinkageDelta = options?.shrinkageDelta ?? 0.25;
  const retMat = options?.returnsMatrix;

  if (n === 0) {
    return {
      n: 0,
      matVec: () => new Float64Array(0),
      quadForm: () => 0,
      toDense: () => new Float64Array(0),
    };
  }

  // Mode 1: Empirical Ledoit-Wolf shrunk annualized covariance from T x N daily returns
  if (retMat && retMat.length >= 30 && retMat[0]?.length === n) {
    const T = retMat.length;
    const means = new Float64Array(n);
    const clean = new Float64Array(T * n);

    for (let t = 0; t < T; t++) {
      const row = retMat[t];
      const base = t * n;
      for (let j = 0; j < n; j++) {
        const val = row[j];
        const v = Number.isFinite(val) ? val : 0;
        clean[base + j] = v;
        means[j] += v;
      }
    }
    for (let j = 0; j < n; j++) {
      means[j] /= T;
    }

    for (let t = 0; t < T; t++) {
      const base = t * n;
      for (let j = 0; j < n; j++) {
        clean[base + j] -= means[j];
      }
    }

    const scale = 252.0 / (T - 1);
    const sigma = new Float64Array(n * n);
    const minDiag = 0.12 * 0.12;

    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        let sum = 0;
        for (let t = 0; t < T; t++) {
          sum += clean[t * n + i] * clean[t * n + j];
        }
        const cov = sum * scale;
        if (i === j) {
          const flooredDiag = Math.max(cov, minDiag);
          sigma[i * n + i] =
            (1.0 - shrinkageDelta) * cov + shrinkageDelta * flooredDiag + 1e-6;
        } else {
          const shrunk = (1.0 - shrinkageDelta) * cov;
          sigma[i * n + j] = shrunk;
          sigma[j * n + i] = shrunk;
        }
      }
    }

    return {
      n,
      matVec(v: Float64Array): Float64Array {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          let acc = 0;
          const rowOff = i * n;
          for (let j = 0; j < n; j++) {
            acc += sigma[rowOff + j] * v[j];
          }
          out[i] = acc;
        }
        return out;
      },
      quadForm(v: Float64Array): number {
        let total = 0;
        for (let i = 0; i < n; i++) {
          let rowDot = 0;
          const rowOff = i * n;
          for (let j = 0; j < n; j++) {
            rowDot += sigma[rowOff + j] * v[j];
          }
          total += v[i] * rowDot;
        }
        return total;
      },
      toDense: () => new Float64Array(sigma),
    };
  }

  // Mode 2: Deterministic single-index factor risk model fallback
  const bVec = new Float64Array(n);
  const idioDiag = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = tickers[i];
    const beta =
      options?.betas?.[t] !== undefined
        ? Number(options.betas[t])
        : options?.sectors?.[t]
          ? sectorBeta(options.sectors[t])
          : 1.0;
    const vol = options?.vols?.[t] !== undefined ? Number(options.vols[t]) : 0.32;
    const mktPart = beta * beta * marketVar;
    const totalVar = Math.max(vol * vol, mktPart + 0.04);
    const idioVar = Math.max(totalVar - mktPart, 0.02);
    bVec[i] = beta;
    idioDiag[i] = idioVar + 1e-6;
  }

  return {
    n,
    matVec(v: Float64Array): Float64Array {
      let bDotV = 0;
      for (let i = 0; i < n; i++) {
        bDotV += bVec[i] * v[i];
      }
      const mktScale = marketVar * bDotV;
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        out[i] = bVec[i] * mktScale + idioDiag[i] * v[i];
      }
      return out;
    },
    quadForm(v: Float64Array): number {
      let bDotV = 0;
      let idioPart = 0;
      for (let i = 0; i < n; i++) {
        bDotV += bVec[i] * v[i];
        idioPart += v[i] * v[i] * idioDiag[i];
      }
      return bDotV * bDotV * marketVar + idioPart;
    },
    toDense(): Float64Array {
      const dense = new Float64Array(n * n);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          dense[i * n + j] =
            bVec[i] * bVec[j] * marketVar + (i === j ? idioDiag[i] : 0);
        }
      }
      return dense;
    },
  };
}
