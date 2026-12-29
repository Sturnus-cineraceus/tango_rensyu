export const memoryVersion = 1;
export const dayMilliseconds = 86_400_000;
const weights = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001,
  1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
  1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);
const defaults = {
  weights, targetRecall: 0.90, masteryDays: 30, promotion: 0.80, demotion: 0.60,
  minStability: 0.001, maxStability: 36_500, maxInterval: 36_500,
};
export const memoryPolicies = Object.freeze({
  word: Object.freeze({ ...defaults }),
  sentence: Object.freeze({ ...defaults }),
  grammar: Object.freeze({ ...defaults }),
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const grade = new Map([['again', 1], ['hard', 2], ['good', 3], ['easy', 4]]);
const initialDifficulty = (w, g) => w[4] - Math.expm1(w[5] * (g - 1));
const factor = decay => Math.expm1(-Math.log(0.9) / decay);

export function isMemory(memory, policy) {
  return memory?.version === memoryVersion &&
    Number.isFinite(memory.stability) &&
    memory.stability >= policy.minStability && memory.stability <= policy.maxStability &&
    Number.isFinite(memory.difficulty) && memory.difficulty >= 1 && memory.difficulty <= 10;
}

export function recallAt(memory, elapsedDays, policy) {
  if (!isMemory(memory, policy) || !Number.isFinite(elapsedDays)) {
    throw new RangeError('想起確率の入力が不正です。');
  }
  const decay = policy.weights[20];
  return (1 + factor(decay) * Math.max(0, elapsedDays) / memory.stability) ** -decay;
}

export function updateMemory(previous, rating, elapsedDays, policy) {
  const g = grade.get(rating);
  if (!g || !Number.isFinite(elapsedDays)) {
    throw new RangeError('記憶評価の入力が不正です。');
  }
  const w = policy.weights;
  let stability = w[g - 1];
  let difficulty = initialDifficulty(w, g);
  if (previous != null) {
    const { stability: s, difficulty: d } = previous;
    const forgotten = 1 - recallAt(previous, elapsedDays, policy);
    if (g === 1) {
      const lapse = w[11] * d ** -w[12] * Math.expm1(w[13] * Math.log1p(s)) * Math.exp(w[14] * forgotten);
      stability = Math.min(lapse, s / Math.exp(w[17] * w[18]));
    } else {
      const modifier = g === 2 ? w[15] : g === 4 ? w[16] : 1;
      stability = s * (1 + Math.exp(w[8]) * (11 - d) * s ** -w[9] * Math.expm1(w[10] * forgotten) * modifier);
    }
    const adjusted = d - w[6] * (g - 3) * (10 - d) / 9;
    difficulty = w[7] * initialDifficulty(w, 4) + (1 - w[7]) * adjusted;
  }
  return {
    version: memoryVersion,
    stability: clamp(stability, policy.minStability, policy.maxStability),
    difficulty: clamp(difficulty, 1, 10),
  };
}

export function reviewInterval(memory, policy) {
  if (!isMemory(memory, policy)) throw new RangeError('復習間隔の入力が不正です。');
  const decay = policy.weights[20];
  const days = memory.stability * Math.expm1(-Math.log(policy.targetRecall) / decay) / factor(decay);
  return clamp(Math.round(days), 1, policy.maxInterval);
}

export function evaluateMastery(previousMastered, predictedRecall, policy) {
  return predictedRecall >= (previousMastered ? policy.demotion : policy.promotion);
}
