const LEVELS = Object.freeze({
  'lvl-hub': Object.freeze({ id: 'lvl-hub', danger: 'SafeMinusOne', almond: 'Available', supplies: 'Available', exits: Object.freeze(['lvl-0-1', 'lvl-37']) }),
  'lvl-37': Object.freeze({ id: 'lvl-37', danger: 'ClassOne', almond: 'Rare', supplies: 'Rare', exits: Object.freeze(['lvl-hub']) }),
  'lvl-0-1': Object.freeze({ id: 'lvl-0-1', danger: 'ClassFour', almond: 'Available', supplies: 'Unknown', exits: Object.freeze(['lvl-hub', 'lvl-end-num']) }),
  'lvl-end-num': Object.freeze({ id: 'lvl-end-num', danger: 'ClassFour', almond: 'Missing', supplies: 'Missing', exits: Object.freeze(['lvl-hub']) }),
  'lvl-run': Object.freeze({ id: 'lvl-run', danger: 'ClassFivePlus', almond: 'Available', supplies: 'Available', exits: Object.freeze(['lvl-hub', 'lvl-37']) }),
  'lvl-fun': Object.freeze({ id: 'lvl-fun', danger: 'ClassFive', almond: 'Available', supplies: 'Available', exits: Object.freeze(['lvl-fun-plus', 'lvl-hub']) }),
  'lvl-fun-plus': Object.freeze({ id: 'lvl-fun-plus', danger: 'ClassFivePlus', almond: 'Available', supplies: 'Available', exits: Object.freeze(['lvl-fun', 'lvl-run']) }),
});

function clampScore(value) {
  if (value < 5) return 5;
  if (value > 99) return 99;
  return value;
}

function dangerBaseScore(danger) {
  switch (danger) {
    case 'SafeMinusOne': return 95;
    case 'ClassOne': return 82;
    case 'ClassFour': return 34;
    case 'ClassFive': return 18;
    case 'ClassFivePlus': return 8;
    default: return 50;
  }
}

function resourceBonus(status, fullBonus) {
  switch (status) {
    case 'Available': return fullBonus;
    case 'Rare': return Math.trunc(fullBonus / 2);
    case 'Unknown': return 0;
    case 'Missing': return -fullBonus;
    default: return 0;
  }
}

export function survivalScore(level) {
  return clampScore(
    dangerBaseScore(level.danger) +
      resourceBonus(level.almond, 6) +
      resourceBonus(level.supplies, 4)
  );
}

export function riskGrade(score) {
  if (score >= 80) return 'safe';
  if (score >= 50) return 'moderate';
  if (score >= 25) return 'dangerous';
  return 'critical';
}

export function findLevel(id) {
  const level = LEVELS[id];
  if (!level) return { ok: false, error: `Рівень не знайдено в базі Gleam: ${id}` };
  return { ok: true, value: level };
}

export function analyzeLevel(id) {
  const found = findLevel(id);
  if (!found.ok) return found;
  const profile = found.value;
  const score = survivalScore(profile);
  return { ok: true, value: { id: profile.id, score, grade: riskGrade(score), exits: [...profile.exits] } };
}

export function listAllLevelIds() {
  return Object.keys(LEVELS);
}