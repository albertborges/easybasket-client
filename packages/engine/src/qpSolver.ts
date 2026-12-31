/**
 * Convex Quadratic Programming (Frank-Wolfe / Conditional Gradient) Buy Allocator.
 *
 * Solves:
 *   min_{b >= 0, sum(b) = buyBudgetWeight} (wPostSell + b - wTarget)^T Sigma (wPostSell + b - wTarget)
 *
 * Restricted strictly to wash-sale-eligible and PDT-eligible constituent indices so
 * reinvestment proceeds seamlessly flow into the most correlated available peers.
 */

import type { CovarianceOperator } from "./covariance";

export function solveQpBuyAllocation(
  wPostSell: Float64Array,
  wTarget: Float64Array,
  sigma: CovarianceOperator,
  eligibleIndices: number[],
  buyBudgetWeight: number,
  maxIter = 400
): Float64Array {
  const n = wTarget.length;
  const b = new Float64Array(n);
  if (buyBudgetWeight <= 1e-8 || eligibleIndices.length === 0) {
    return b;
  }

  let underSum = 0;
  for (const i of eligibleIndices) {
    underSum += Math.max(wTarget[i] - wPostSell[i], 0);
  }
  if (underSum > 1e-10) {
    for (const i of eligibleIndices) {
      b[i] = buyBudgetWeight * (Math.max(wTarget[i] - wPostSell[i], 0) / underSum);
    }
  } else {
    let twSum = 0;
    for (const i of eligibleIndices) {
      twSum += Math.max(wTarget[i], 1e-8);
    }
    for (const i of eligibleIndices) {
      b[i] = buyBudgetWeight * (Math.max(wTarget[i], 1e-8) / twSum);
    }
  }

  const d = new Float64Array(n);
  const direction = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    d[i] = wPostSell[i] + b[i] - wTarget[i];
  }

  for (let iter = 0; iter < maxIter; iter++) {
    const sigmaD = sigma.matVec(d);

    let bestJ = eligibleIndices[0];
    let bestGrad = 2.0 * sigmaD[bestJ];
    for (let k = 1; k < eligibleIndices.length; k++) {
      const idx = eligibleIndices[k];
      const g = 2.0 * sigmaD[idx];
      if (g < bestGrad) {
        bestGrad = g;
        bestJ = idx;
      }
    }

    for (let i = 0; i < n; i++) {
      direction[i] = -b[i];
    }
    direction[bestJ] += buyBudgetWeight;

    let gap = 0;
    for (let i = 0; i < n; i++) {
      gap -= 2.0 * sigmaD[i] * direction[i];
    }
    if (gap < 1e-10) {
      break;
    }

    const sd = sigma.matVec(direction);
    let denom = 0;
    let num = 0;
    for (let i = 0; i < n; i++) {
      denom += direction[i] * sd[i];
      num -= d[i] * sd[i];
    }
    if (denom <= 1e-14) {
      break;
    }
    const alpha = Math.max(0, Math.min(1, num / denom));
    if (alpha <= 1e-10) {
      break;
    }

    for (let i = 0; i < n; i++) {
      b[i] += alpha * direction[i];
      d[i] = wPostSell[i] + b[i] - wTarget[i];
    }
  }

  let bSum = 0;
  for (let i = 0; i < n; i++) {
    if (b[i] < 1e-7) b[i] = 0;
    bSum += b[i];
  }
  if (bSum > 0) {
    const scale = buyBudgetWeight / bSum;
    for (let i = 0; i < n; i++) {
      b[i] *= scale;
    }
  }
  return b;
}
