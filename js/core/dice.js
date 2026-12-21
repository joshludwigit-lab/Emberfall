(function () {
  window.Emberfall = window.Emberfall || {};

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  // Parse dice expressions like "2d6+3", "1d8", "3d4+3", "1d10-1"
  function parseDice(expr) {
    if (typeof expr === 'number') {
      return { count: 0, sides: 0, mod: expr };
    }
    const clean = String(expr || '0').replace(/\s+/g, '').toLowerCase();
    const m = clean.match(/^(\d*)d(\d+)([+-]\d+)?$/);
    if (!m) {
      const n = parseInt(clean, 10);
      return { count: 0, sides: 0, mod: isNaN(n) ? 0 : n };
    }
    return {
      count: m[1] ? parseInt(m[1], 10) : 1,
      sides: parseInt(m[2], 10),
      mod: m[3] ? parseInt(m[3], 10) : 0,
    };
  }

  function rollDice(expr, opts = {}) {
    const parsed = parseDice(expr);
    const count = opts.crit ? parsed.count * 2 : parsed.count;
    const rolls = [];
    for (let i = 0; i < count; i++) {
      rolls.push(randInt(1, parsed.sides));
    }
    const sum = rolls.reduce((a, b) => a + b, 0);
    const bonus = opts.bonus || 0;
    const total = Math.max(0, sum + parsed.mod + bonus);
    const modTotal = parsed.mod + bonus;
    const text = count > 0
      ? `${count}d${parsed.sides}[${rolls.join(',')}]${modTotal > 0 ? `+${modTotal}` : modTotal < 0 ? `${modTotal}` : ''} = ${total}`
      : `${total}`;
    return {
      expr,
      count,
      sides: parsed.sides,
      rolls,
      mod: modTotal,
      total,
      text,
    };
  }

  // D20 roll with advantage / disadvantage / halfling lucky
  function rollD20(opts = {}) {
    const mode = opts.advantage && !opts.disadvantage
      ? 'adv'
      : opts.disadvantage && !opts.advantage
        ? 'dis'
        : 'normal';

    let d1 = randInt(1, 20);
    let d2 = mode !== 'normal' ? randInt(1, 20) : null;
    let luckyReroll = false;

    let raw = d1;
    if (mode === 'adv') raw = Math.max(d1, d2);
    else if (mode === 'dis') raw = Math.min(d1, d2);

    if (opts.lucky && raw === 1) {
      luckyReroll = true;
      d1 = randInt(1, 20);
      if (mode !== 'normal') d2 = randInt(1, 20);
      raw = mode === 'adv' ? Math.max(d1, d2) : mode === 'dis' ? Math.min(d1, d2) : d1;
    }

    const mod = opts.mod || 0;
    const extra = opts.extraDice ? rollDice(opts.extraDice) : null;
    const total = raw + mod + (extra ? extra.total : 0);

    return {
      mode,
      d1,
      d2,
      raw,
      mod,
      extra,
      luckyReroll,
      total,
      isNat20: raw === 20,
      isNat1: raw === 1,
      sides: 20,
    };
  }

  // Roll 4d6 drop lowest for character creation
  function roll4d6DropLowest() {
    const rolls = [randInt(1, 6), randInt(1, 6), randInt(1, 6), randInt(1, 6)];
    const sorted = [...rolls].sort((a, b) => a - b);
    const dropped = sorted[0];
    const total = sorted[1] + sorted[2] + sorted[3];
    return { rolls, dropped, total };
  }

  // Roll 2d6 for open-map player movement distance (2..12)
  function roll2d6() {
    const d1 = randInt(1, 6);
    const d2 = randInt(1, 6);
    return { d1, d2, total: d1 + d2 };
  }

  // Kept for backwards compatibility
  function roll1d10() {
    const d1 = randInt(1, 10);
    return { d1, total: d1 };
  }

  function abilityMod(score) {
    return Math.floor((score - 10) / 2);
  }

  function formatMod(mod) {
    return mod >= 0 ? `+${mod}` : `${mod}`;
  }

  function profBonus(level) {
    return Math.ceil((level || 1) / 4) + 1;
  }

  window.Emberfall.DICE = {
    randInt,
    parseDice,
    rollDice,
    rollD20,
    roll1d10,
    roll2d6,
    roll4d6DropLowest,
    abilityMod,
    formatMod,
    profBonus,
  };
})();
