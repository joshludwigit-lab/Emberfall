(function () {
  window.Emberfall = window.Emberfall || {};

  const { RULES, DICE, STATE } = window.Emberfall;

  function hasStatus(unit, statusId) {
    return (unit.statuses || []).some((s) => s.id === statusId);
  }

  function getStatus(unit, statusId) {
    return (unit.statuses || []).find((s) => s.id === statusId) || null;
  }

  function addStatus(unit, statusId, duration = 2, extra = {}) {
    if (!unit.statuses) unit.statuses = [];
    const existing = unit.statuses.find((s) => s.id === statusId);
    if (existing) {
      existing.duration = Math.max(existing.duration, duration);
      Object.assign(existing, extra);
    } else {
      unit.statuses.push({ id: statusId, duration, ...extra });
    }
  }

  function removeStatus(unit, statusId) {
    if (!unit.statuses) return;
    unit.statuses = unit.statuses.filter((s) => s.id !== statusId);
  }

  function getItemData(itemId) {
    return itemId ? RULES.ITEMS[itemId] || null : null;
  }

  function getWeapon(unit) {
    if (unit.team === 'enemy') return unit.attack;
    return getItemData(unit.equipment && unit.equipment.weapon) || { id: 'unarmed', name: 'Unarmed Strike', slot: 'weapon', kind: 'melee', damage: '1d4', flatDamage: 1, range: 1 };
  }

  function getClassGearSlots(classId) {
    switch (classId) {
      case 'wizard': return ['weapon', 'armor', 'ring'];
      case 'rogue':
      case 'hunter': return ['weapon', 'armor', 'boots'];
      case 'necromancer': return ['weapon', 'armor', 'amulet'];
      case 'fighter':
      case 'cleric':
      default: return ['weapon', 'armor', 'helmet'];
    }
  }

  function canClassUseItem(classId, d) {
    if (!d) return false;
    if (d.disallowedClass && d.disallowedClass === classId) return false;
    if (Array.isArray(d.allowedClasses) && d.allowedClasses.length > 0) {
      return d.allowedClasses.includes(classId);
    }
    if (d.allowedClass) return d.allowedClass === classId;
    return true;
  }

  function getSetBonus(hero) {
    if (!hero || hero.team !== 'player' || !hero.equipment) {
      return { mult: 1, resourceMult: 1, costMult: 1, tier: null, color: null, label: null };
    }
    const rankMap = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 3 };
    const slots = getClassGearSlots(hero.classId);
    let minRank = 99;
    for (const slot of slots) {
      const item = getItemData(hero.equipment[slot]);
      if (!item) return { mult: 1, resourceMult: 1, costMult: 1, tier: null, color: null, label: null };
      const r = rankMap[item.rarity] ?? 0;
      if (r < minRank) minRank = r;
    }
    if (minRank === 1) return { mult: 1.15, resourceMult: 1.25, costMult: 1.2, tier: 'green', color: '#4ade80', label: 'Green Set ×1.15' };
    if (minRank === 2) return { mult: 1.3, resourceMult: 1.5, costMult: 1.35, tier: 'blue', color: '#60a5fa', label: 'Blue Set ×1.3' };
    if (minRank >= 3) return { mult: 1.5, resourceMult: 2.0, costMult: 1.5, tier: 'purple', color: '#c084fc', label: 'Purple Set ×1.5' };
    return { mult: 1, resourceMult: 1, costMult: 1, tier: null, color: null, label: null };
  }

  function getAbilityCost(hero, baseCost) {
    if (!baseCost || baseCost <= 0) return 0;
    const cm = getSetBonus(hero).costMult || 1;
    return Math.ceil(baseCost * cm);
  }

  function getResourceWeaponBonus(hero) {
    if (!hero || hero.team !== 'player') return 0;
    let res = 0;
    if (hero.usesStamina) res = hero.stamina || 0;
    else if (hero.usesSpirit) res = hero.spirit || 0;
    else if (hero.usesMana) res = hero.mana || 0;
    else if (hero.usesDex) res = hero.dex || 0;
    else if (hero.usesCorruption) res = hero.corruption || 0;
    else if (hero.usesFocus) res = hero.focus || 0;
    return Math.min(5, Math.floor(Math.max(0, res) / 5));
  }

  function getBaseWeaponDamage(hero, weaponOverride = null) {
    const w = weaponOverride || getWeapon(hero);
    const flat = w?.flatDamage ?? 0;
    if (!hero || hero.team !== 'player') return flat;
    const raw = flat + getEquipBonus(hero, 'bonusBaseWeaponDmg') + getResourceWeaponBonus(hero);
    return w?.baseDmgMult ? Math.round(raw * w.baseDmgMult) : raw;
  }

  function getEquipBonus(hero, key) {
    if (!hero || hero.team !== 'player' || !hero.equipment) return 0;
    let total = 0;
    for (const slot of ['weapon', 'armor', 'helmet', 'boots', 'gloves', 'amulet', 'ring', 'shield']) {
      const d = getItemData(hero.equipment[slot]);
      if (d && d[key]) total += d[key];
    }
    return total;
  }

  function resolveAbilityForHero(hero, abId) {
    if (abId === 'wizard_bolt' && hasEquipFlag(hero, 'shadowBolt')) {
      return RULES.ABILITIES_DB.wizard_shadow_bolt || null;
    }
    if (abId === 'wizard_portal' && hasEquipFlag(hero, 'mindscorch')) {
      return RULES.ABILITIES_DB.wizard_mindscorch || null;
    }
    if (abId === 'necro_bleed' && hasEquipFlag(hero, 'necroShadowBolt')) {
      return RULES.ABILITIES_DB.necro_shadowbolt || null;
    }
    if (abId === 'hunter_summon_wolf' && hasEquipFlag(hero, 'summonBear')) {
      return RULES.ABILITIES_DB.hunter_summon_bear || null;
    }
    const ab = RULES.ABILITIES_DB[abId];
    if (!ab) return null;
    if (ab.kind === 'ring_dynamic') {
      const ring = getItemData(hero?.equipment?.ring);
      if (!ring || !ring.grantsAbility) return null;
      return RULES.ABILITIES_DB[ring.grantsAbility] || null;
    }
    return ab;
  }

  function recalcDerivedPools(hero) {
    if (!hero || hero.team !== 'player') return;
    const rMult = getSetBonus(hero).resourceMult || 1;
    // HP bonuses stay unchanged (not multiplied by set tier)
    if (hero.baseMaxHp !== undefined) {
      const newMaxHp = hero.baseMaxHp + getEquipBonus(hero, 'bonusHp');
      const diff = newMaxHp - hero.maxHp;
      hero.maxHp = newMaxHp;
      hero.hp = Math.min(hero.maxHp, Math.max(1, hero.hp + (diff > 0 ? diff : 0)));
    }
    if (hero.usesStamina) {
      const newMaxSt = Math.max(0, Math.round(((hero.baseMaxStamina || 10) + getEquipBonus(hero, 'bonusStamina') + getEquipBonus(hero, 'bonusResource')) * rMult));
      const diff = newMaxSt - (hero.maxStamina || 0);
      hero.maxStamina = newMaxSt;
      hero.stamina = Math.min(hero.maxStamina, Math.max(0, (hero.stamina ?? newMaxSt) + (diff > 0 ? diff : 0)));
    }
    if (hero.usesSpirit) {
      const newMaxSp = Math.round(((hero.baseMaxSpirit || 10) + getEquipBonus(hero, 'bonusSpirit') + getEquipBonus(hero, 'bonusResource')) * rMult);
      const diff = newMaxSp - (hero.maxSpirit || 0);
      hero.maxSpirit = newMaxSp;
      hero.spirit = Math.min(hero.maxSpirit, Math.max(0, (hero.spirit ?? newMaxSp) + (diff > 0 ? diff : 0)));
    }
    if (hero.usesMana) {
      const newMaxM = Math.round(((hero.baseMaxMana || 10) + getEquipBonus(hero, 'bonusMana') + getEquipBonus(hero, 'bonusResource')) * rMult);
      const diff = newMaxM - (hero.maxMana || 0);
      hero.maxMana = newMaxM;
      hero.mana = Math.min(hero.maxMana, Math.max(0, (hero.mana ?? newMaxM) + (diff > 0 ? diff : 0)));
    }
    if (hero.usesDex) {
      const newMaxD = Math.round(((hero.baseMaxDex || 10) + getEquipBonus(hero, 'bonusDex') + getEquipBonus(hero, 'bonusResource')) * rMult);
      const diff = newMaxD - (hero.maxDex || 0);
      hero.maxDex = newMaxD;
      hero.dex = Math.min(hero.maxDex, Math.max(0, (hero.dex ?? newMaxD) + (diff > 0 ? diff : 0)));
    }
    if (hero.usesCorruption) {
      const newMaxC = Math.round(((hero.baseMaxCorruption || 10) + getEquipBonus(hero, 'bonusCorruption') + getEquipBonus(hero, 'bonusResource')) * rMult);
      const diff = newMaxC - (hero.maxCorruption || 0);
      hero.maxCorruption = newMaxC;
      hero.corruption = Math.min(hero.maxCorruption, Math.max(0, (hero.corruption ?? newMaxC) + (diff > 0 ? diff : 0)));
    }
    if (hero.usesFocus) {
      const newMaxF = Math.round(((hero.baseMaxFocus || 10) + getEquipBonus(hero, 'bonusFocus') + getEquipBonus(hero, 'bonusResource')) * rMult);
      const diff = newMaxF - (hero.maxFocus || 0);
      hero.maxFocus = newMaxF;
      hero.focus = Math.min(hero.maxFocus, Math.max(0, (hero.focus ?? newMaxF) + (diff > 0 ? diff : 0)));
    }
  }

  function getHeroShopPotionState(hero, potionId) {
    if (!hero.shopPotionLimits) hero.shopPotionLimits = {};
    if (!hero.shopPotionLimits[potionId]) {
      hero.shopPotionLimits[potionId] = { remaining: 3, restockIn: 0 };
    }
    return hero.shopPotionLimits[potionId];
  }

  function tickShopPotionRestock(hero) {
    if (!hero || !hero.shopPotionLimits) return;
    for (const [potionId, entry] of Object.entries(hero.shopPotionLimits)) {
      if (entry.restockIn > 0) {
        entry.restockIn -= 1;
        if (entry.restockIn <= 0) {
          entry.restockIn = 0;
          entry.remaining = 3;
          const pName = RULES.ITEMS[potionId]?.name || potionId;
          STATE.addLog(`🛒 Shop restocked ${pName} (3/3) for ${hero.name}!`, 'loot');
        }
      }
    }
  }

  function generateClassShopItems(classId, count = 6) {
    const basePotionIds = new Set(['healing_potion', 'teleport_potion', ...Object.values(RULES.CLASS_POTIONS || {})]);
    const rarityW = { uncommon: 6, rare: 4, epic: 2, legendary: 1 };
    const candidates = RULES.SHOP_STOCK
      .map((s) => RULES.ITEMS[s.id])
      .filter((d) => {
        if (!d || basePotionIds.has(d.id)) return false;
        if (!rarityW[d.rarity]) return false; // Green tier (uncommon) or higher only!
        return (d.allowedClass || Array.isArray(d.allowedClasses))
          ? canClassUseItem(classId, d)
          : (d.slot === 'consumable' || d.slot === 'misc');
      });
    const unique = [];
    const seen = new Set();
    for (const d of candidates) {
      if (!seen.has(d.id)) { seen.add(d.id); unique.push(d); }
    }
    const chosen = [];
    const pool = [...unique];
    while (chosen.length < count && pool.length > 0) {
      const totalW = pool.reduce((s, d) => s + (rarityW[d.rarity] || 1), 0);
      let roll = Math.random() * totalW;
      let idx = 0;
      for (let i = 0; i < pool.length; i++) {
        roll -= rarityW[pool[i].rarity] || 1;
        if (roll <= 0) { idx = i; break; }
      }
      chosen.push(pool[idx].id);
      pool.splice(idx, 1);
    }
    return chosen;
  }

  function getZoneShopStockForHero(state, zoneId, hero) {
    if (!state.shopStockByZone) state.shopStockByZone = {};
    if (!state.shopStockByZone[zoneId]) state.shopStockByZone[zoneId] = {};
    if (!state.shopStockByZone[zoneId][hero.classId]) {
      state.shopStockByZone[zoneId][hero.classId] = generateClassShopItems(hero.classId, 6);
    }
    return state.shopStockByZone[zoneId][hero.classId];
  }

  function refillHeroPools(hero) {
    if (!hero || hero.team !== 'player') return;
    recalcDerivedPools(hero);
    hero.hp = hero.maxHp;
    if (hero.usesStamina) hero.stamina = hero.maxStamina;
    if (hero.usesSpirit) hero.spirit = hero.maxSpirit;
    if (hero.usesMana) hero.mana = hero.maxMana;
    if (hero.usesDex) hero.dex = hero.maxDex;
    if (hero.usesCorruption) hero.corruption = hero.maxCorruption;
    if (hero.usesFocus) hero.focus = hero.maxFocus;
    if (hero.maxSpellSlots) hero.spellSlots = STATE.deepClone(hero.maxSpellSlots);
  }

  function hasFocus(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.focus || 0) >= cost;
  }

  function spendFocus(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.focus = Math.max(0, (unit.focus || 0) - cost);
  }

  function restoreFocus(hero, amount = 6) {
    if (!hero.usesFocus) return 0;
    const before = hero.focus || 0;
    hero.focus = Math.min(hero.maxFocus, before + amount);
    return hero.focus - before;
  }

  function getHunterWolfTier(hero) {
    const rankMap = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 3 };
    const slots = getClassGearSlots('hunter');
    let minRank = 99;
    for (const slot of slots) {
      const item = getItemData(hero?.equipment?.[slot]);
      if (!item) { minRank = 0; break; }
      const r = rankMap[item.rarity] ?? 0;
      if (r < minRank) minRank = r;
    }
    if (minRank >= 3) return { hp: 20, dmg: 3, label: 'Purple' };
    if (minRank === 2) return { hp: 15, dmg: 3, label: 'Blue' };
    return { hp: 10, dmg: 3, label: minRank === 1 ? 'Green' : 'Base' };
  }

  function getWizardMaxMagicArmor(hero) {
    if (!hero || hero.team !== 'player' || hero.classId !== 'wizard') return 0;
    return Math.ceil((hero.maxHp || 1) / 3);
  }

  function getHolyArmorMax(hero) {
    if (!hero || hero.team !== 'player') return 0;
    const pct = getEquipBonus(hero, 'holyArmorStartPct');
    if (pct <= 0) return 0;
    return Math.ceil((hero.maxHp || 1) * pct);
  }

  function drainUnitResource(target, amount) {
    if (!target || target.team !== 'player') return { drained: 0, label: null };
    const pools = [
      { flag: 'usesStamina', key: 'stamina', label: 'Stamina' },
      { flag: 'usesSpirit', key: 'spirit', label: 'Spirit' },
      { flag: 'usesMana', key: 'mana', label: 'Mana' },
      { flag: 'usesDex', key: 'dex', label: 'Dexterity' },
      { flag: 'usesCorruption', key: 'corruption', label: 'Corruption' },
      { flag: 'usesFocus', key: 'focus', label: 'Focus' },
    ];
    for (const p of pools) {
      if (target[p.flag]) {
        const cur = target[p.key] || 0;
        const drained = amount === Infinity ? cur : Math.min(cur, Math.max(0, amount));
        target[p.key] = Math.max(0, cur - drained);
        return { drained, label: p.label };
      }
    }
    return { drained: 0, label: null };
  }

  function cleanseNegativeStatuses(unit) {
    if (!unit) return 0;
    const negIds = new Set(['burning', 'bleeding', 'poisoned', 'frozen', 'crippled', 'discouraged', 'malice', 'silenced', 'stunned', 'prone', 'restrained', 'frightened', 'blinded']);
    const before = (unit.statuses || []).length;
    unit.statuses = (unit.statuses || []).filter((s) => !negIds.has(s.id));
    let removed = before - unit.statuses.length;
    if (Array.isArray(unit.burnStacks) && unit.burnStacks.length > 0) {
      removed += unit.burnStacks.length;
      unit.burnStacks = [];
    }
    if (Array.isArray(unit.bleedStacks) && unit.bleedStacks.length > 0) {
      removed += unit.bleedStacks.length;
      unit.bleedStacks = [];
    }
    return removed;
  }

  function getNecroLifesteal(hero) {
    if (!hero || hero.team !== 'player' || hero.classId !== 'necromancer' || !hero.equipment) return 0;
    const rankMap = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 3 };
    const slots = getClassGearSlots('necromancer');
    let minRank = 99;
    for (const slot of slots) {
      const item = getItemData(hero.equipment[slot]);
      if (!item) return 0;
      const r = rankMap[item.rarity] ?? 0;
      if (r < minRank) minRank = r;
    }
    if (minRank >= 3) return 5;
    if (minRank === 2) return 3;
    if (minRank === 1) return 2;
    return 0;
  }

  function hasCorruption(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.corruption || 0) >= cost;
  }

  function spendCorruption(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.corruption = Math.max(0, (unit.corruption || 0) - cost);
  }

  function restoreCorruption(hero, amount = 6) {
    if (!hero.usesCorruption) return 0;
    const before = hero.corruption || 0;
    hero.corruption = Math.min(hero.maxCorruption, before + amount);
    return hero.corruption - before;
  }

  function hasDex(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.dex || 0) >= cost;
  }

  function spendDex(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.dex = Math.max(0, (unit.dex || 0) - cost);
  }

  function restoreDex(hero, amount = 6) {
    if (!hero.usesDex) return 0;
    const before = hero.dex || 0;
    hero.dex = Math.min(hero.maxDex, before + amount);
    return hero.dex - before;
  }

  function hasMana(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.mana || 0) >= cost;
  }

  function spendMana(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.mana = Math.max(0, (unit.mana || 0) - cost);
  }

  function restoreMana(hero, amount = 6) {
    if (!hero.usesMana) return 0;
    const before = hero.mana || 0;
    hero.mana = Math.min(hero.maxMana, before + amount);
    return hero.mana - before;
  }

  function hasStamina(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.stamina || 0) >= cost;
  }

  function spendStamina(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.stamina = Math.max(0, (unit.stamina || 0) - cost);
  }

  function hasSpirit(unit, cost) {
    if (!cost || cost <= 0) return true;
    return (unit.spirit || 0) >= cost;
  }

  function spendSpirit(unit, cost) {
    if (!cost || cost <= 0) return;
    unit.spirit = Math.max(0, (unit.spirit || 0) - cost);
  }

  function restoreSpirit(hero, amount = 6) {
    if (!hero.usesSpirit) return 0;
    const before = hero.spirit || 0;
    hero.spirit = Math.min(hero.maxSpirit, before + amount);
    return hero.spirit - before;
  }

  function getSpellBonus(unit) {
    let bonus = 0;
    if (unit.team === 'player' && unit.equipment) {
      const w = getItemData(unit.equipment.weapon);
      const a = getItemData(unit.equipment.armor);
      if (w?.spellBonus) bonus += w.spellBonus;
      if (a?.spellBonus) bonus += a.spellBonus;
    }
    return bonus;
  }

  function getSpellDC(unit) {
    if (unit.team === 'enemy') return 14;
    return 11 + DICE.profBonus(unit.level) + getSpellBonus(unit);
  }

  function getSpellAttackBonus(unit) {
    if (unit.team === 'enemy') return 6;
    const accBonus = Math.round(getEquipBonus(unit, 'bonusAtkPct') / 5);
    return 2 + DICE.profBonus(unit.level) + getSpellBonus(unit) + accBonus;
  }

  function getSkillBonus(unit, skill) {
    let total = DICE.profBonus(unit.level || 1);
    if (unit.team === 'player') {
      const race = RULES.RACES[unit.race];
      const cls = RULES.CLASSES[unit.classId];
      if (race?.skillBonuses?.[skill]) total += race.skillBonuses[skill];
      if (cls?.skillBonuses?.[skill]) total += cls.skillBonuses[skill];
      for (const it of unit.inventory || []) {
        const d = getItemData(it.id);
        if (d?.skillBonus?.[skill]) total += d.skillBonus[skill];
      }
    }
    return total;
  }

  function getAttackBonus(unit, weaponOverride = null) {
    if (unit.team === 'enemy') return weaponOverride ? weaponOverride.atkBonus : unit.attack.atkBonus;
    const w = weaponOverride || getWeapon(unit);
    // +10% accuracy per weapon tier on d20 (+2 Green, +4 Blue, +6 Purple/Legendary)
    const tierAcc = { common: 0, uncommon: 2, rare: 4, epic: 6, legendary: 6 }[w?.rarity] || 0;
    const accBonus = Math.round(getEquipBonus(unit, 'bonusAtkPct') / 5);
    return 2 + DICE.profBonus(unit.level) + (w.bonusAtk || 0) + tierAcc + accBonus;
  }

  function getUnitAC(unit) {
    if (unit.team === 'enemy') {
      let ac = unit.ac;
      const sh = getStatus(unit, 'shielded');
      if (sh) ac += sh.bonusAC || 2;
      return ac;
    }
    const armor = getItemData(unit.equipment && unit.equipment.armor);
    let ac = armor ? armor.baseAC : 10;
    const shield = getItemData(unit.equipment && unit.equipment.shield);
    if (shield) ac += shield.acBonus || 2;
    const sh = getStatus(unit, 'shielded');
    if (sh) ac += sh.bonusAC || 2;
    return ac;
  }

  function isAlive(unit) {
    return !!unit && unit.hp > 0 && !unit.needsRespawn;
  }

  // ==================== SAFE ZONES (3x3 Corners) ====================
  function getSafeZoneAt(floor, x, y) {
    if (!floor || !floor.safeZones) return null;
    return floor.safeZones.find((z) => x >= z.x1 && x <= z.x2 && y >= z.y1 && y <= z.y2) || null;
  }

  function isInSafeZone(floor, x, y) {
    return !!getSafeZoneAt(floor, x, y);
  }

  function unitInSafeZone(state, unit) {
    return unit && unit.team === 'player' && isInSafeZone(state.floor, unit.x, unit.y);
  }

  // Can attacker attack or cast offensively at target?
  function canAttackTarget(state, attacker, target) {
    if (!attacker || !target || attacker.uid === target.uid) return false;
    if (!isAlive(target)) return false;
    // Safe zones protect players from ALL attacks (both PvP and monsters!)
    if (target.team === 'player' && unitInSafeZone(state, target)) return false;
    if (attacker.team === 'player' && target.team === 'player' && unitInSafeZone(state, attacker)) return false;
    return true;
  }

  // ==================== COMBAT RESOLUTION ====================

  // Grid helpers
  function tileAt(floor, x, y) {
    if (!floor || y < 0 || y >= floor.height || x < 0 || x >= floor.width) return '#';
    return floor.rows[y][x];
  }

  function isTileWalkable(floor, x, y) {
    const t = tileAt(floor, x, y);
    return t !== '#' && t !== 'p';
  }

  function isTileCover(floor, x, y) {
    return tileAt(floor, x, y) === 'p';
  }

  function distChebyshev(x1, y1, x2, y2) {
    return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2));
  }

  function distEuclidean(x1, y1, x2, y2) {
    return Math.hypot(x1 - x2, y1 - y2);
  }

  function unitAt(state, x, y, excludeUid = null) {
    return STATE.getAllUnits().find(
      (u) => u.uid !== excludeUid && isAlive(u) && u.x === x && u.y === y
    ) || null;
  }

  function hasLineOfSight(floor, x1, y1, x2, y2) {
    let cx = x1;
    let cy = y1;
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);
    const sx = x1 < x2 ? 1 : -1;
    const sy = y1 < y2 ? 1 : -1;
    let err = dx - dy;
    let safety = 0;
    while (safety++ < 64) {
      if (cx === x2 && cy === y2) return true;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; cx += sx; }
      if (e2 < dx) { err += dx; cy += sy; }
      if (cx === x2 && cy === y2) return true;
      if (tileAt(floor, cx, cy) === '#') return false;
    }
    return true;
  }

  function hasHalfCover(floor, ax, ay, dx, dy) {
    if (distChebyshev(ax, ay, dx, dy) <= 1) return false;
    let cx = ax;
    let cy = ay;
    const adx = Math.abs(dx - ax);
    const ady = Math.abs(dy - ay);
    const sx = ax < dx ? 1 : -1;
    const sy = ay < dy ? 1 : -1;
    let err = adx - ady;
    let safety = 0;
    while (safety++ < 64) {
      const e2 = 2 * err;
      if (e2 > -ady) { err -= ady; cx += sx; }
      if (e2 < adx) { err += adx; cy += sy; }
      if (cx === dx && cy === dy) return false;
      if (isTileCover(floor, cx, cy)) return true;
    }
    return false;
  }

  // Open map: BFS movement (each tile costs 1 so 2d6 feels super crisp & fair!)
  function getReachableTiles(state, unit, maxMove, blockSafeZones = false) {
    const floor = state.floor;
    const startKey = `${unit.x},${unit.y}`;
    const dist = { [startKey]: 0 };
    const parent = {};
    const queue = [{ x: unit.x, y: unit.y, cost: 0 }];
    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [-1, 1], [1, -1], [-1, -1],
    ];

    while (queue.length > 0) {
      const cur = queue.shift();
      for (const [dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (!isTileWalkable(floor, nx, ny)) continue;
        if (blockSafeZones && isInSafeZone(floor, nx, ny)) continue;
        if (dx !== 0 && dy !== 0 && !isTileWalkable(floor, cur.x + dx, cur.y) && !isTileWalkable(floor, cur.x, cur.y + dy)) continue;

        const occ = unitAt(state, nx, ny, unit.uid);
        if (occ) continue; // in free-for-all nobody walks straight through rivals or monsters

        const newCost = cur.cost + 1;
        if (newCost > maxMove) continue;
        const nKey = `${nx},${ny}`;
        if (newCost < (dist[nKey] ?? Infinity)) {
          dist[nKey] = newCost;
          parent[nKey] = { x: cur.x, y: cur.y };
          queue.push({ x: nx, y: ny, cost: newCost });
        }
      }
    }

    const reachable = {};
    for (const [key, cost] of Object.entries(dist)) {
      if (key !== startKey) reachable[key] = cost;
    }
    return { reachable, parent, dist };
  }

  function reconstructPath(parent, startX, startY, endX, endY) {
    const path = [];
    let cur = { x: endX, y: endY };
    const startKey = `${startX},${startY}`;
    let guard = 0;
    while (cur && `${cur.x},${cur.y}` !== startKey && guard++ < 64) {
      path.unshift(cur);
      cur = parent[`${cur.x},${cur.y}`];
    }
    return path;
  }

  // ==================== START OPEN ARENA ====================
  function startArena(state) {
    const template = window.Emberfall.CAMPAIGN.arena;
    state.floor = STATE.deepClone(template);
    state.enemies = [];
    state.groundLoot = [];
    state.shopStockByZone = {};
    state.round = 1;
    state.winnerUid = null;
    state.screen = 'play';

    // Place each player in a starting corner safe zone (avoiding overlap when > 4 players!)
    const usedSpawns = new Set();
    state.party.forEach((hero, i) => {
      const sz = template.safeZones[i % template.safeZones.length];
      let spot = { x: sz.spawn.x, y: sz.spawn.y };
      if (usedSpawns.has(`${spot.x},${spot.y}`)) {
        let found = false;
        for (let ty = sz.y1; ty <= sz.y2 && !found; ty++) {
          for (let tx = sz.x1; tx <= sz.x2 && !found; tx++) {
            if (tx === sz.shop.x && ty === sz.shop.y) continue;
            if (!usedSpawns.has(`${tx},${ty}`) && isTileWalkable(state.floor, tx, ty)) {
              spot = { x: tx, y: ty };
              found = true;
            }
          }
        }
      }
      usedSpawns.add(`${spot.x},${spot.y}`);
      hero.x = spot.x;
      hero.y = spot.y;
      recalcDerivedPools(hero);
      hero.hp = hero.maxHp;
      if (hero.usesStamina) hero.stamina = hero.maxStamina;
      if (hero.usesSpirit) hero.spirit = hero.maxSpirit;
      if (hero.usesMana) hero.mana = hero.maxMana;
      if (hero.usesDex) hero.dex = hero.maxDex;
      if (hero.usesCorruption) hero.corruption = hero.maxCorruption;
      if (hero.usesFocus) { hero.focus = hero.maxFocus; hero.wolves = []; }
      hero.shopPotionLimits = {};
      hero.cooldowns = {};
      hero.statuses = [];
      hero.needsRespawn = false;
      hero.rolledMove = false;
      hero.movementLeft = 0;
      hero.lastRoll2d6 = null;
      hero.hasAction = true;
      hero.hasBonusAction = true;
    });

    // Pre-roll random Green+ shop stock for each corner safe zone and class
    for (const z of template.safeZones || []) {
      state.shopStockByZone[z.id] = {};
      for (const classId of Object.keys(RULES.CLASSES)) {
        state.shopStockByZone[z.id][classId] = generateClassShopItems(classId, 6);
      }
    }

    // Spawn the Evil Wizard in the center sanctum!
    const wiz = STATE.createEnemyInstance('evil_wizard', template.evilWizardPos.x, template.evilWizardPos.y);
    state.evilWizardUid = wiz.uid;
    state.enemies.push(wiz);

    // Spawn initial Green, Blue & Purple monsters
    template.initialMonsters.forEach((m, idx) => {
      const inst = STATE.createEnemyInstance(m.archetype, m.x, m.y, '');
      state.enemies.push(inst);
    });

    // Build turn order: Players first (shuffled by initiative), then enemies act smoothly each round!
    const pEntries = state.party.map((h) => ({ u: h, r: DICE.rollD20({ mod: DICE.abilityMod(h.stats.DEX) }).total }));
    pEntries.sort((a, b) => b.r - a.r);

    // Turn order contains only players (monsters stand still and only act when attacked in a Duel!)
    state.initiativeOrder = pEntries.map((e) => e.u.uid);
    state.turnIndex = 0;

    prepareUnitTurn(state, STATE.getActiveUnit());
    STATE.addLog('Welcome to Emberfall — Free-for-All!', 'system', 'Roll 2d6 each turn to move. Defeat Green/Blue/Purple monsters for loot & gold, battle rivals outside the 3×3 corners, and slay Malakor the Evil Wizard to WIN!');
    return true;
  }

  // ==================== WEIGHTED LOOT DROPS ====================
  function pickWeighted(pool) {
    const total = pool.reduce((s, p) => s + p.w, 0);
    let r = Math.random() * total;
    for (const p of pool) {
      r -= p.w;
      if (r <= 0) return p.id;
    }
    return pool[0].id;
  }

  function rollMonsterLoot(tier) {
    const table = RULES.LOOT_TABLES[tier] || RULES.LOOT_TABLES.green;
    const gold = DICE.randInt(table.goldRange[0], table.goldRange[1]);
    const items = [];
    if (Math.random() < table.dropChance) items.push(pickWeighted(table.pool));
    if (Math.random() < table.extraDropChance) items.push(pickWeighted(table.pool));
    return { gold, items };
  }

  function spawnLootDrop(state, x, y, gold, items, tier = 'green', label = 'Loot Pouch') {
    if (gold <= 0 && (!items || !items.length)) return null;
    // Merge onto existing pile on same tile if any
    const existing = state.groundLoot.find((l) => l.x === x && l.y === y);
    if (existing) {
      existing.gold += gold;
      existing.items.push(...(items || []));
      if (tier === 'purple' || (tier === 'blue' && existing.tier === 'green')) existing.tier = tier;
      return existing;
    }
    const drop = {
      uid: STATE.uid('loot'),
      x,
      y,
      gold: gold || 0,
      items: [...(items || [])],
      tier,
      label,
    };
    state.groundLoot.push(drop);
    return drop;
  }

  function collectLootAt(state, hero, x, y) {
    const idx = state.groundLoot.findIndex((l) => l.x === x && l.y === y);
    if (idx < 0) return null;
    const drop = state.groundLoot.splice(idx, 1)[0];
    hero.gold += drop.gold || 0;
    const names = [];
    for (const itemId of drop.items || []) {
      hero.inventory.push({ uid: STATE.uid('itm'), id: itemId });
      names.push(RULES.ITEMS[itemId]?.name || itemId);
    }
    STATE.addLog(
      `${hero.name} scoops up ${drop.gold}g${names.length ? ` and ${names.join(', ')}` : ''}!`,
      'loot'
    );
    return { gold: drop.gold, items: drop.items, names };
  }

  // ==================== DAMAGE, DEATH, RESPAWN, VICTORY ====================
  function countEquippedAtLeast(hero, minRank) {
    if (!hero || hero.team !== 'player' || !hero.equipment) return 0;
    const rankMap = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 3 };
    let count = 0;
    for (const slot of getClassGearSlots(hero.classId)) {
      const d = getItemData(hero.equipment[slot]);
      if (d && (rankMap[d.rarity] ?? 0) >= minRank) count += 1;
    }
    return count;
  }

  function countEquippedEpics(hero) {
    return countEquippedAtLeast(hero, 3);
  }

  function hasEquipFlag(hero, flag) {
    if (!hero || hero.team !== 'player' || !hero.equipment) return false;
    for (const slot of ['weapon', 'armor', 'helmet', 'boots', 'gloves', 'amulet', 'ring', 'shield']) {
      const d = getItemData(hero.equipment[slot]);
      if (d && d[flag]) return true;
    }
    return false;
  }

  function applyDamage(state, target, amount, attacker = null, opts = {}) {
    let dmg = Math.max(0, Math.floor(amount));
    // Malakor's Arcane Shield: scales damage taken by equipped Epics (always deals at least 1 dmg!)
    if (dmg > 0 && target && (target.isBoss || target.archetype === 'evil_wizard') && attacker && attacker.team === 'player') {
      const have = countEquippedEpics(attacker);
      if (have < 3) {
        const mult = have === 2 ? 0.85 : 0.55;
        const before = dmg;
        dmg = Math.max(1, Math.ceil(dmg * mult));
        STATE.addLog(`🛡 Malakor's Arcane Shield reduces ${attacker.name}'s dmg to ${Math.round(mult * 100)}% (${before} → ${dmg}; ${have}/3 Epics equipped).`, 'spell');
      }
    }
    // Soft Tier Armor for Blue & Purple monsters: players can always deal damage (min 1),
    // but fighting with only 1 piece of lower-tier gear scales damage down significantly!
    if (dmg > 0 && target && target.team === 'enemy' && !target.isBoss && attacker && attacker.team === 'player') {
      if (target.tier === 'blue') {
        const bluePlus = countEquippedAtLeast(attacker, 2);
        const greenPlus = countEquippedAtLeast(attacker, 1);
        if (bluePlus === 0 && greenPlus < 3) {
          const mult = greenPlus === 2 ? 0.8 : (greenPlus === 1 ? 0.55 : 0.4);
          const before = dmg;
          dmg = Math.max(1, Math.ceil(dmg * mult));
          STATE.addLog(`🛡 ${target.name}'s Rare Armor reduces ${attacker.name}'s dmg to ${Math.round(mult * 100)}% (${before} → ${dmg}; ${greenPlus}/3 Green+ gear).`, 'spell');
        }
      } else if (target.tier === 'purple') {
        const purplePlus = countEquippedAtLeast(attacker, 3);
        const bluePlus = countEquippedAtLeast(attacker, 2);
        if (purplePlus === 0 && bluePlus < 3) {
          const mult = bluePlus === 2 ? 0.8 : (bluePlus === 1 ? 0.55 : 0.4);
          const before = dmg;
          dmg = Math.max(1, Math.ceil(dmg * mult));
          STATE.addLog(`🛡 ${target.name}'s Epic Armor reduces ${attacker.name}'s dmg to ${Math.round(mult * 100)}% (${before} → ${dmg}; ${bluePlus}/3 Blue+ gear).`, 'spell');
        }
      }
    }
    // Brawler's Boots: all attacks do +25% more damage!
    if (dmg > 0 && attacker && attacker.team === 'player') {
      const bMult = getEquipBonus(attacker, 'allAttackDmgMult');
      if (bMult > 0 && bMult !== 1) dmg = Math.round(dmg * bMult);
    }
    // Shadowcloak: reduces incoming magic spell damage by 50%!
    if (dmg > 0 && opts.isMagic && hasEquipFlag(target, 'magicImmune')) {
      const before = dmg;
      dmg = Math.ceil(dmg * 0.5);
      STATE.addLog(`🌑 ${target.name}’s Shadowcloak halves magic damage (${before} → ${dmg})!`, 'spell');
    }
    // Shadowcloak: All attacks against Rogue roll a d6; 1 or 2 = 0 damage!
    if (dmg > 0 && attacker && hasEquipFlag(target, 'evadeOn12')) {
      const evadeRoll = DICE.rollDice('1d6').total;
      if (evadeRoll <= 2) {
        STATE.addLog(`🌑 Shadowcloak Dodge! Rolled d6=${evadeRoll} → 0 damage!`, 'spell');
        return 0;
      }
      STATE.addLog(`🌑 Shadowcloak check: d6=${evadeRoll} (hit lands).`, 'info');
    }
    // Rogue Dodge ability: 70% chance to dodge the next 2 incoming attacks!
    if (dmg > 0 && attacker && hasStatus(target, 'rogue_dodge')) {
      const ds = getStatus(target, 'rogue_dodge');
      ds.charges = (ds.charges ?? 1) - 1;
      ds.duration = ds.charges;
      if (ds.charges <= 0) removeStatus(target, 'rogue_dodge');
      const pct = DICE.randInt(1, 100);
      const gearDodgeMod = getEquipBonus(target, 'dodgePct');
      const dodgeThreshold = Math.max(0, Math.min(95, 70 + gearDodgeMod));
      if (pct <= dodgeThreshold) {
        STATE.addLog(`💨 ${target.name} DODGES the attack! (Rolled ${pct}/100 ≤ ${dodgeThreshold}%!)`, 'spell');
        return 0;
      }
      STATE.addLog(`💨 ${target.name}’s Dodge check failed (${pct}/100).`, 'info');
    }
    // Mindshield Robe: When attacked, roll d6; 5 or 6 = 0 damage!
    if (dmg > 0 && attacker && hasEquipFlag(target, 'negateOn56')) {
      const shieldRoll = DICE.rollDice('1d6').total;
      if (shieldRoll >= 5) {
        STATE.addLog(`✨ Mindshield Robe! Rolled d6=${shieldRoll} → 0 damage!`, 'spell');
        return 0;
      }
      STATE.addLog(`✨ Mindshield Robe check: d6=${shieldRoll} (hit lands).`, 'info');
    }
    // Gear dodge bonus (e.g., Deflector Chestpiece: +15% dodge chance)
    if (dmg > 0 && attacker) {
      const gearDodge = getEquipBonus(target, 'dodgePct');
      if (gearDodge > 0) {
        const dRoll = DICE.randInt(1, 100);
        if (dRoll <= gearDodge) {
          STATE.addLog(`🛡 Deflector! Rolled ${dRoll}/100 (≤ ${gearDodge}%) → 0 damage!`, 'spell');
          return 0;
        }
      }
    }
    // Wraithstaff: On all attacks, roll d6; 5 or 6 = DOUBLE damage!
    if (dmg > 0 && attacker && !opts.noDouble && hasEquipFlag(attacker, 'doubleOn56')) {
      const wrRoll = DICE.rollDice('1d6').total;
      if (wrRoll >= 5) {
        dmg *= 2;
        STATE.addLog(`🔮 Wraithstaff! Rolled d6=${wrRoll} → DAMAGE DOUBLED (${dmg})!`, 'crit');
      }
    }
    // Battle Rage: next 3 outgoing attacks deal +1 bonus damage!
    if (dmg > 0 && attacker && attacker.uid !== target.uid && hasStatus(attacker, 'battle_rage')) {
      const br = getStatus(attacker, 'battle_rage');
      dmg += 1;
      br.charges = (br.charges ?? 1) - 1;
      br.duration = br.charges;
      if (br.charges <= 0) removeStatus(attacker, 'battle_rage');
      STATE.addLog(`😡 Battle Rage adds +1 dmg (${dmg} total)!`, 'crit');
    }
    if (dmg > 0 && attacker && hasStatus(attacker, 'crippled')) {
      const cs = getStatus(attacker, 'crippled');
      const before = dmg;
      const mult = cs.pct !== undefined ? cs.pct : 0.5;
      dmg = Math.ceil(dmg * mult);
      cs.charges = (cs.charges ?? 1) - 1;
      cs.duration = cs.charges;
      if (cs.charges <= 0) removeStatus(attacker, 'crippled');
      STATE.addLog(`🩹 ${attacker.name} is Crippled! Damage reduced (${before} → ${dmg}).`, 'spell');
    }
    if (dmg > 0 && attacker && hasStatus(attacker, 'discouraged')) {
      const dSt = getStatus(attacker, 'discouraged');
      const pct = dSt?.pct !== undefined ? dSt.pct : 0.5;
      const before = dmg;
      dmg = Math.ceil(dmg * pct);
      STATE.addLog(`🕯 ${attacker.name} is Discouraged! Damage reduced to ${Math.round(pct * 100)}% (${before} → ${dmg}).`, 'spell');
    }
    if (dmg > 0 && attacker && attacker.uid !== target.uid && hasStatus(attacker, 'malice')) {
      const mSt = getStatus(attacker, 'malice');
      const rPct = mSt?.reflectPct !== undefined ? mSt.reflectPct : 0.5;
      removeStatus(attacker, 'malice');
      const recoil = Math.ceil(dmg * rPct);
      STATE.addLog(`👁 Malice! ${attacker.name} deals ${recoil} damage (${Math.round(rPct * 100)}%) to itself!`, 'spell');
      applyDamage(state, attacker, recoil, null);
    }
    // Fighter Shield Block: absorbs damage from Shield Armor bar before HP (excess spills over!)
    if (dmg > 0 && hasStatus(target, 'blocking') && (target.shieldArmor || 0) > 0) {
      const absorbed = Math.min(target.shieldArmor, dmg);
      target.shieldArmor -= absorbed;
      dmg -= absorbed;
      if (target.shieldArmor <= 0) {
        target.shieldArmor = 0;
        removeStatus(target, 'blocking');
        STATE.addLog(`🛡 ${target.name}’s Shield Block absorbs ${absorbed} dmg and SHATTERS!${dmg > 0 ? ` (${dmg} dmg spills to HP!)` : ''}`, 'spell');
      } else {
        STATE.addLog(`🛡 ${target.name}’s Shield Block absorbs ${absorbed} dmg (${target.shieldArmor}/${target.maxShieldArmor || target.maxStamina || absorbed} left)!`, 'spell');
      }
      if (dmg <= 0) return 0;
    }
    // Summoned Wolf companion(s) intercept incoming attacker damage for the Hunter
    if (dmg > 0 && attacker && target.team === 'player' && Array.isArray(target.wolves) && target.wolves.length > 0) {
      let remaining = dmg;
      while (remaining > 0 && target.wolves.length > 0) {
        const w = target.wolves[0];
        const absorbed = Math.min(w.hp, remaining);
        w.hp -= absorbed;
        remaining -= absorbed;
        if (w.hp <= 0) {
          target.wolves.shift();
          STATE.addLog(`${w.icon || '🐺'} ${target.name}’s ${w.name} absorbs ${absorbed} dmg and falls!`, 'hit');
          if (w.isSprite && attacker && attacker.hp > 0) {
            const sb = getSetBonus(target);
            const scaledBolt = getBaseWeaponDamage(target) * (sb.mult || 1);
            const expDmg = Math.max(1, Math.ceil(scaledBolt * 0.25));
            STATE.addLog(`✨ ${target.name}’s Sprite shatters! Explodes for ${expDmg} dmg (25% scaled Bolt)!`, 'spell');
            applyDamage(state, attacker, expDmg, target, { isMagic: true, noDouble: true });
          }
        } else {
          STATE.addLog(`${w.icon || '🐺'} ${target.name}’s ${w.name} absorbs ${absorbed} dmg (${w.hp}/${w.maxHp} HP left)!`, 'spell');
        }
      }
      if (remaining <= 0) return dmg;
      dmg = remaining;
    }
    // Wizard Magic Armor absorbs damage BEFORE HP!
    if (dmg > 0 && target.team === 'player' && target.classId === 'wizard' && (target.magicArmor || 0) > 0) {
      const absorbed = Math.min(target.magicArmor, dmg);
      target.magicArmor -= absorbed;
      dmg -= absorbed;
      STATE.addLog(`🛡 ${target.name}’s Magic Armor absorbs ${absorbed} dmg (${target.magicArmor}/${target.maxMagicArmor || getWizardMaxMagicArmor(target)} left)!`, 'spell');
      if (dmg <= 0) {
        // Necromancer lifesteal checks original hit before shield? Only steal when damage lands cleanly or absorbed.
        return 0;
      }
    }
    // Divine Protection: Holy Armor absorbs incoming damage!
    if (dmg > 0 && target.team === 'player' && (target.holyArmor || 0) > 0) {
      const absorbed = Math.min(target.holyArmor, dmg);
      target.holyArmor -= absorbed;
      dmg -= absorbed;
      STATE.addLog(`✨ ${target.name}’s Holy Armor absorbs ${absorbed} dmg (${target.holyArmor}/${target.maxHolyArmor || getHolyArmorMax(target)} left)!`, 'spell');
      if (dmg <= 0) return 0;
    }
    // Grand Sorcerer Robe: Magic Shield absorbs 50% of incoming damage using Mana!
    if (dmg > 0 && target.team === 'player' && target.usesMana && hasEquipFlag(target, 'manaShield') && (target.mana || 0) > 0) {
      const absorbCap = Math.ceil(dmg * 0.5);
      const absorbed = Math.min(target.mana, absorbCap);
      target.mana -= absorbed;
      dmg -= absorbed;
      STATE.addLog(`🔮 ${target.name}’s Magic Shield absorbs ${absorbed} dmg with Mana (${target.mana}/${target.maxMana} MP left)!`, 'spell');
      if (dmg <= 0) return 0;
    }
    target.hp = Math.max(0, target.hp - dmg);
    // Necromancer passive: every attack steals HP (Green: 2, Blue: 3, Purple: 5)
    if (dmg > 0 && attacker && attacker.team === 'player' && attacker.classId === 'necromancer' && attacker.uid !== target.uid && attacker.hp > 0) {
      const steal = getNecroLifesteal(attacker);
      if (steal > 0) {
        const before = attacker.hp;
        attacker.hp = Math.min(attacker.maxHp, attacker.hp + steal);
        const healed = attacker.hp - before;
        if (healed > 0) STATE.addLog(`🩸 ${attacker.name} steals +${healed} HP (Lifesteal)!`, 'heal');
      }
    }
    if (target.hp === 0) {
      if (hasStatus(target, 'reincarnate')) {
        const rSt = getStatus(target, 'reincarnate');
        removeStatus(target, 'reincarnate');
        const isVoid = rSt?.voidReincarnate || hasEquipFlag(target, 'voidReincarnate');
        const enhanced = !isVoid && hasEquipFlag(target, 'enhancedReincarnate');
        const pct = isVoid ? 0.3 : (enhanced ? 0.75 : 0.5);
        target.hp = Math.ceil(target.maxHp * pct);
        if (target.usesCorruption) target.corruption = Math.ceil(target.maxCorruption * pct);
        target.needsRespawn = false;
        STATE.addLog(`☠ Reincarnate triggers! ${target.name} rises with ${target.hp} HP${target.usesCorruption ? ` & ${target.corruption} Corruption` : ''} (${isVoid ? '30% — Voidrobe' : enhanced ? '75% — Deathrobe' : '50%'})!`, 'crit');
        return dmg;
      }
      if (target.team === 'player' && hasEquipFlag(target, 'surviveKillingBlow') && !target.usedUnbreakableThisFight) {
        target.usedUnbreakableThisFight = true;
        target.hp = 1;
        if (target.usesStamina) target.stamina = target.maxStamina;
        target.needsRespawn = false;
        STATE.addLog(`🛡 Unbreakable Chestplate triggers! ${target.name} survives at 1 HP & refills Stamina!`, 'crit');
        return dmg;
      }
      if (target.team === 'enemy') {
        handleEnemyDeath(state, target, attacker);
      } else {
        handlePlayerDeath(state, target, attacker);
      }
    } else if (target.team === 'player' && dmg > 0) {
      // Demonrobe: when HP drops below 30%, spawn a Demon (25% HP, deals current base dmg/t)!
      if (target.hp < target.maxHp * 0.3 && hasEquipFlag(target, 'demonSpawnBelow30') && !target.usedDemonSpawnThisFight) {
        target.usedDemonSpawnThisFight = true;
        const dHp = Math.max(1, Math.ceil(target.maxHp * 0.25));
        target.wolves = target.wolves || [];
        target.wolves.push({ name: 'Demon', icon: '😈', hp: dHp, maxHp: dHp, dmg: getBaseWeaponDamage(target), isDemon: true, dynamicBaseDmg: true });
        STATE.addLog(`😈 Demonrobe triggers! ${target.name} summons a Demon (${dHp} HP, deals current base dmg each turn)!`, 'crit');
      }
      // Lightning Boots: if an attack leaves the Rogue with 1–3 HP (not a killing blow), auto-retreat!
      if (target.hp <= 3) {
        const retHp = getEquipBonus(target, 'autoRetreatHp');
        if (retHp > 0 && target.hp <= retHp) {
          target.pendingAutoRetreat = true;
          STATE.addLog(`⚡ ${target.name}’s Lightning Boots trigger! Left at ${target.hp} HP — retreats from battle!`, 'spell');
        }
      }
    }
    return dmg;
  }

  function applyHealing(target, amount) {
    const heal = Math.max(0, Math.floor(amount));
    target.hp = Math.min(target.maxHp, target.hp + heal);
    return heal;
  }

  function handleEnemyDeath(state, enemy, killer) {
    if (enemy.isBoss) {
      STATE.addLog(`👑 ${killer ? killer.name : 'A hero'} SLAYS Malakor the Evil Wizard and WINS Emberfall!`, 'level');
      if (killer && killer.team === 'player') {
        killer.gold += 300;
        killer.monsterKills += 1;
        state.winnerUid = killer.uid;
      }
      state.lastKillLoot = { name: enemy.name, gold: 300, items: [], itemEntries: [], autoLooted: true, isBoss: true };
      state.screen = 'victory';
      return;
    }

    const loot = rollMonsterLoot(enemy.tier || 'green');
    if (killer && killer.team === 'player') {
      killer.monsterKills = (killer.monsterKills || 0) + 1;
    }

    // Drop loot & gold on monster's tile — melee killer auto-grabs it immediately!
    const drop = spawnLootDrop(state, enemy.x, enemy.y, loot.gold, loot.items, enemy.tier, `${enemy.name}’s Loot`);
    const itemNames = loot.items.map((id) => RULES.ITEMS[id]?.name || id);
    const autoLooted = !!(killer && killer.team === 'player' && distChebyshev(killer.x, killer.y, enemy.x, enemy.y) <= 1);
    let itemEntries = [];
    if (autoLooted) {
      const prevLen = (killer.inventory || []).length;
      collectLootAt(state, killer, enemy.x, enemy.y);
      itemEntries = (killer.inventory || []).slice(prevLen).map((it) => ({ uid: it.uid, id: it.id }));
      STATE.addLog(`${killer.name} defeated ${enemy.name}! Loot auto-collected.`, 'loot');
    } else {
      itemEntries = loot.items.map((id) => ({ uid: null, id }));
      STATE.addLog(
        `${enemy.name} fell! Dropped ${loot.gold}g${itemNames.length ? ` + ${itemNames.join(', ')}` : ''} at (${enemy.x},${enemy.y}) — first to grab keeps it!`,
        'loot'
      );
    }

    state.lastKillLoot = {
      name: enemy.name,
      tier: enemy.tier,
      gold: loot.gold,
      items: itemNames,
      itemEntries,
      autoLooted,
      isBoss: false,
    };

    // Remove dead enemy from initiative & enemies array, then immediately spawn a replacement in the same tier!
    state.initiativeOrder = state.initiativeOrder.filter((id) => id !== enemy.uid);
    state.enemies = state.enemies.filter((e) => e.uid !== enemy.uid);
    spawnReplacementMonster(state, enemy.tier || 'green');
    return drop;
  }

  function spawnReplacementMonster(state, tier) {
    const floor = state.floor;
    if (!floor) return null;
    const archByTier = {
      green: ['giant_rat', 'goblin', 'slime'],
      blue: ['skeleton_knight', 'crypt_spider', 'orc_marauder'],
      purple: ['shadow_wraith', 'obsidian_golem', 'ember_drake'],
    };
    const pool = archByTier[tier] || archByTier.green;
    const wiz = floor.evilWizardPos || { x: Math.floor(floor.width / 2), y: Math.floor(floor.height / 2) };
    const corners = (floor.safeZones || []).map((z) => z.spawn);
    const openTiles = [];
    const fallbackTiles = [];
    for (let y = 1; y < floor.height - 1; y++) {
      for (let x = 1; x < floor.width - 1; x++) {
        if (!isTileWalkable(floor, x, y)) continue;
        if (isInSafeZone(floor, x, y)) continue;
        if (unitAt(state, x, y)) continue;
        fallbackTiles.push({ x, y });
        const dWiz = distChebyshev(x, y, wiz.x, wiz.y);
        const dCorner = corners.length ? Math.min(...corners.map((c) => distChebyshev(x, y, c.x, c.y))) : 99;
        if (tier === 'purple' && dWiz <= 4) openTiles.push({ x, y });
        else if (tier === 'blue' && dWiz >= 5 && dWiz <= 8) openTiles.push({ x, y });
        else if (tier === 'green' && dCorner <= 5) openTiles.push({ x, y });
      }
    }
    const candidates = openTiles.length ? openTiles : fallbackTiles;
    if (!candidates.length) return null;
    const spot = candidates[DICE.randInt(0, candidates.length - 1)];
    const archId = pool[DICE.randInt(0, pool.length - 1)];
    const inst = STATE.createEnemyInstance(archId, spot.x, spot.y);
    state.enemies.push(inst);
    STATE.addLog(`A new ${tier.toUpperCase()} monster (${inst.name}) spawns in the arena!`, 'system');
    return inst;
  }

  function handlePlayerDeath(state, victim, killer) {
    victim.deaths = (victim.deaths || 0) + 1;
    victim.needsRespawn = true;
    victim.statuses = [];

    // Lose 50% of victim's gold + 1 random inventory item
    const droppedGold = Math.floor((victim.gold || 0) * 0.5);
    victim.gold = Math.max(0, victim.gold - droppedGold);
    const droppedItemIds = [];
    if (Array.isArray(victim.inventory) && victim.inventory.length > 0) {
      const rIdx = Math.floor(Math.random() * victim.inventory.length);
      const removed = victim.inventory.splice(rIdx, 1)[0];
      if (removed && removed.id) droppedItemIds.push(removed.id);
    }
    const droppedItemNames = droppedItemIds.map((id) => RULES.ITEMS[id]?.name || id);

    if (killer && killer.team === 'player' && killer.uid !== victim.uid) {
      // PvP victory: gold and loot go DIRECTLY into the winning player's inventory!
      killer.playerKills = (killer.playerKills || 0) + 1;
      killer.gold += droppedGold;
      const gainedEntries = [];
      for (const itemId of droppedItemIds) {
        const entry = { uid: STATE.uid('itm'), id: itemId };
        killer.inventory.push(entry);
        gainedEntries.push({ uid: entry.uid, id: entry.id });
      }
      state.lastKillLoot = {
        name: victim.name,
        gold: droppedGold,
        items: droppedItemNames,
        itemEntries: gainedEntries,
        autoLooted: true,
        isBoss: false,
        isPvp: true,
      };
      STATE.addLog(`💀 ${killer.name} defeated ${victim.name}! Took ${droppedGold}g${droppedItemNames.length ? ` & ${droppedItemNames.join(', ')}` : ''} straight to inventory!`, 'crit');
    } else {
      // Lost to a monster: loot drops onto the tile where the player died!
      if (droppedGold > 0 || droppedItemIds.length > 0) {
        spawnLootDrop(state, victim.x, victim.y, droppedGold, droppedItemIds, 'blue', `${victim.name}’s Spoils`);
      }
      STATE.addLog(`💀 ${victim.name} was slain at (${victim.x},${victim.y})! Choose any corner Safe Zone to respawn.${droppedGold || droppedItemNames.length ? ` (Dropped ${droppedGold}g${droppedItemNames.length ? ` & ${droppedItemNames.join(', ')}` : ''})` : ''}`, 'crit');
    }
  }

  function respawnPlayerAtCorner(state, hero, cornerId) {
    const zone = state.floor.safeZones.find((z) => z.id === cornerId) || state.floor.safeZones[0];
    // Find an unoccupied tile inside the chosen 3x3 safe zone
    let spot = { x: zone.spawn.x, y: zone.spawn.y };
    if (unitAt(state, spot.x, spot.y, hero.uid)) {
      for (let y = zone.y1; y <= zone.y2; y++) {
        for (let x = zone.x1; x <= zone.x2; x++) {
          if (!unitAt(state, x, y, hero.uid)) {
            spot = { x, y };
            break;
          }
        }
      }
    }
    hero.x = spot.x;
    hero.y = spot.y;
    recalcDerivedPools(hero);
    hero.hp = hero.maxHp;
    if (hero.usesStamina) hero.stamina = hero.maxStamina;
    if (hero.usesSpirit) hero.spirit = hero.maxSpirit;
    if (hero.usesMana) hero.mana = hero.maxMana;
    if (hero.usesDex) hero.dex = hero.maxDex;
    if (hero.usesCorruption) hero.corruption = hero.maxCorruption;
    if (hero.usesFocus) { hero.focus = hero.maxFocus; hero.wolves = []; }
    hero.spellSlots = STATE.deepClone(hero.maxSpellSlots);
    hero.cooldowns = {};
    hero.statuses = [];
    hero.needsRespawn = false;
    STATE.addLog(`${hero.name} respawns at ${zone.name}!`, 'heal');
    return zone;
  }

  // ==================== COMBAT RESOLUTION ====================
  function resolveAttack(state, attacker, target, opts = {}) {
    const isSpell = !!opts.isSpell;
    const weapon = opts.weapon || (isSpell ? null : getWeapon(attacker));
    const atkBonus = isSpell
      ? getSpellAttackBonus(attacker)
      : getAttackBonus(attacker, weapon) + (opts.atkBonus || 0);

    const cover = !opts.ignoreCover && hasHalfCover(state.floor, attacker.x, attacker.y, target.x, target.y);
    const targetAC = getUnitAC(target) + (cover ? 2 : 0);

    let advantage = !!opts.advantage;
    let disadvantage = !!opts.disadvantage;
    if (hasStatus(attacker, 'hidden')) advantage = true;
    if (hasStatus(target, 'marked')) advantage = true;
    if (hasStatus(target, 'prone') && distChebyshev(attacker.x, attacker.y, target.x, target.y) <= 1) advantage = true;
    if (hasStatus(attacker, 'poisoned')) disadvantage = true;
    if (hasStatus(target, 'dodging')) disadvantage = true;
    if (hasStatus(target, 'hidden')) disadvantage = true;

    const lucky = attacker.team === 'player' && RULES.RACES[attacker.race]?.lucky;
    const roll = DICE.rollD20({ advantage, disadvantage, mod: atkBonus, lucky });
    const critThreshold = (weapon && weapon.critRange) || 20;
    const isCrit = roll.raw >= critThreshold;
    const isMiss = roll.raw === 1 || (!isCrit && roll.total < targetAC);
    const blindMiss = !isMiss && hasStatus(attacker, 'blinded') && DICE.randInt(1, 2) === 1;
    const accPen = getEquipBonus(target, 'enemyAccPenaltyPct');
    const glareMiss = !isMiss && !blindMiss && accPen > 0 && DICE.randInt(1, 100) <= accPen;
    const tDodgePen = getEquipBonus(target, 'dodgePct');
    const negDodgeBonusHit = tDodgePen < 0 ? Math.round(-tDodgePen / 5) : 0;
    const isHitWithPen = negDodgeBonusHit > 0 && isMiss && !isCrit && roll.raw !== 1 && (roll.total + negDodgeBonusHit >= targetAC);

    if (hasStatus(attacker, 'hidden')) removeStatus(attacker, 'hidden');
    if (hasStatus(target, 'marked') && (!isMiss || isHitWithPen) && !blindMiss && !glareMiss) removeStatus(target, 'marked');

    const atkLabel = opts.label || (weapon ? weapon.name : 'Attack');
    const detail = `d20(${roll.raw}${roll.d2 !== null ? `/${roll.d2}` : ''}) ${DICE.formatMod(atkBonus + negDodgeBonusHit)} = ${roll.total + negDodgeBonusHit} vs AC ${targetAC}${cover ? ' (+2 cover)' : ''}${negDodgeBonusHit > 0 ? ` (Brawler -${-tDodgePen}% dodge)` : ''}${blindMiss ? ' (BLINDED 50% miss!)' : ''}${glareMiss ? ` (Polished Chestpiece -${accPen}% acc miss!)` : ''}`;

    if ((isMiss && !isHitWithPen) || blindMiss || glareMiss) {
      STATE.addLog(`${attacker.name} misses ${target.name} with ${atkLabel}${blindMiss ? ' (Blinded!)' : glareMiss ? ' (Polished Chestpiece!)' : ''}.`, 'miss', detail);
      return { hit: false, crit: false, damage: 0, roll, targetAC, cover, detail, label: atkLabel };
    }

    let dmgExpr = opts.dice || (weapon ? weapon.damage : '1d6');
    let totalDmg = 0;
    if (!opts.dice && weapon && weapon.flatDamage !== undefined) {
      const effBase = attacker.team === 'player'
        ? Math.round(getBaseWeaponDamage(attacker, weapon) * (getSetBonus(attacker).mult || 1))
        : weapon.flatDamage;
      totalDmg = isCrit ? effBase * 2 : effBase;
    } else {
      const dmgMod = (!isSpell && attacker.team === 'player' && weapon) ? (weapon.bonusDmg || 0) : 0;
      const baseRoll = DICE.rollDice(dmgExpr, { crit: isCrit, bonus: dmgMod });
      totalDmg = baseRoll.total;
    }
    // Deathdealer Axe: on base weapon attack, roll d20; 15+ doubles base damage!
    if (!opts.dice && weapon && weapon.doubleBaseOn15d20) {
      const ddRoll = DICE.randInt(1, 20);
      if (ddRoll >= 15) {
        totalDmg *= 2;
        STATE.addLog(`🪓 Deathdealer Axe! Rolled d20=${ddRoll} (15+) → base damage DOUBLED (${totalDmg})!`, 'crit');
      } else {
        STATE.addLog(`🪓 Deathdealer Axe roll: d20=${ddRoll} (normal dmg).`, 'info');
      }
    }
    if (opts.extraDice) totalDmg += DICE.rollDice(opts.extraDice, { crit: isCrit }).total;
    if (!isSpell && attacker.team === 'player' && weapon?.bonusRadiant) totalDmg += DICE.rollDice(weapon.bonusRadiant, { crit: isCrit }).total;

    const dealt = applyDamage(state, target, totalDmg, attacker, { isMagic: isSpell });
    const wasBlocked = totalDmg > 0 && dealt === 0;

    // Staff of Illusions: when hit by a critical hit, spawn a Sprite (25% max HP)!
    if (isCrit && !wasBlocked && target.hp > 0 && target.team === 'player' && hasEquipFlag(target, 'spriteOnCrit')) {
      const sHp = Math.max(1, Math.ceil(target.maxHp * 0.25));
      target.wolves = target.wolves || [];
      target.wolves.push({ name: 'Sprite', icon: '✨', hp: sHp, maxHp: sHp, dmg: 0, isSprite: true, justSpawned: true });
      STATE.addLog(`✨ Staff of Illusions! ${target.name} summons a Sprite (${sHp} HP)!`, 'crit');
    }

    // Dragon Shortsword: stacking fire damage (1 dmg/t for 3 turns per hit)
    if (!wasBlocked && !opts.dice && weapon && weapon.stackingBurn && target.hp > 0) {
      target.burnStacks = target.burnStacks || [];
      target.burnStacks.push({ dmg: weapon.stackingBurn.dmg, turns: weapon.stackingBurn.turns });
      STATE.addLog(`🔥 Dragon Shortsword ignites ${target.name} (+${weapon.stackingBurn.dmg}/t for ${weapon.stackingBurn.turns}t • ${target.burnStacks.length} stack${target.burnStacks.length === 1 ? '' : 's'})!`, 'spell');
    }

    if (!wasBlocked && opts.inflictStatus && target.hp > 0) {
      const saveRes = resolveSavingThrow(target, opts.saveAbility || 'CON', opts.saveDC || getSpellDC(attacker));
      if (!saveRes.success) {
        addStatus(target, opts.inflictStatus, opts.statusDuration || 2);
        STATE.addLog(`${target.name} is ${RULES.STATUS_INFO[opts.inflictStatus]?.name || opts.inflictStatus}!`, 'spell', saveRes.detail);
      }
    }

    if (wasBlocked) {
      STATE.addLog(`${target.name} BLOCKED ${attacker.name}’s ${atkLabel} (0 dmg)!`, 'spell', detail);
    } else {
      STATE.addLog(
        `${isCrit ? 'CRITICAL! ' : ''}${attacker.name} hits ${target.name} with ${atkLabel} for ${dealt} dmg!`,
        isCrit ? 'crit' : 'attack',
        detail
      );
    }

    return { hit: true, crit: isCrit, blocked: wasBlocked, damage: dealt, roll, targetAC, cover, detail, label: atkLabel };
  }

  function resolveSavingThrow(target, ability, dc) {
    const prof = target.team === 'player' ? DICE.profBonus(target.level) : 0;
    const adv = target.team === 'player' && ability === 'CON' && RULES.RACES[target.race]?.resistPoison;
    const roll = DICE.rollD20({ mod: prof, advantage: adv });
    const success = roll.total >= dc;
    return {
      success,
      roll,
      dc,
      detail: `Save: d20(${roll.raw}) ${DICE.formatMod(prof)} = ${roll.total} vs DC ${dc} (${success ? 'PASS' : 'FAIL'})`,
    };
  }

  function restoreManaSlots(hero, amount = 2) {
    let restored = 0;
    const levels = Object.keys(hero.maxSpellSlots || {}).map(Number).sort((a, b) => a - b);
    for (let i = 0; i < amount; i++) {
      for (const lvl of levels) {
        if ((hero.spellSlots[lvl] || 0) < hero.maxSpellSlots[lvl]) {
          hero.spellSlots[lvl] = (hero.spellSlots[lvl] || 0) + 1;
          restored += 1;
          break;
        }
      }
    }
    return restored;
  }

  function restoreStamina(hero, amount = 6) {
    if (!hero.usesStamina) return 0;
    const before = hero.stamina || 0;
    hero.stamina = Math.min(hero.maxStamina, before + amount);
    return hero.stamina - before;
  }

  function hasSpellSlot(unit, slotLevel) {
    return !slotLevel || slotLevel <= 0 || (unit.spellSlots && unit.spellSlots[slotLevel] > 0);
  }

  function spendSpellSlot(unit, slotLevel) {
    if (slotLevel > 0 && unit.spellSlots && unit.spellSlots[slotLevel] > 0) unit.spellSlots[slotLevel] -= 1;
  }

  // ==================== LEVEL UP ====================
  function restoreActiveResource(hero, amount = 2) {
    if (!hero || hero.team !== 'player' || amount <= 0) return { amount: 0, label: '' };
    if (hero.usesStamina) return { amount: restoreStamina(hero, amount + getEquipBonus(hero, 'extraStaminaPerTurn')), label: 'STM' };
    if (hero.usesDex) return { amount: restoreDex(hero, amount), label: 'DEX' };
    // Mana, Spirit, Focus, and Corruption do not auto-restore (must rest at an Inn).
    return { amount: 0, label: '' };
  }

  function applyLevelUp() {
    // Level-up system removed
    return false;
  }

  // ==================== RESPAWN MONSTERS EACH ROUND ====================
  function respawnMissingMonsters(state) {
    const floor = state.floor;
    const archByTier = {
      green: ['giant_rat', 'goblin', 'slime'],
      blue: ['skeleton_knight', 'crypt_spider', 'orc_marauder'],
      purple: ['shadow_wraith', 'obsidian_golem', 'ember_drake'],
    };

    for (const tier of ['green', 'blue', 'purple']) {
      const current = state.enemies.filter((e) => e.tier === tier && e.hp > 0).length;
      const target = floor.targetMonsterCounts[tier] || 4;
      if (current < target) {
        const pool = floor.spawnPools[tier] || [];
        const free = pool.filter((p) => !unitAt(state, p.x, p.y));
        if (free.length > 0) {
          const spot = free[DICE.randInt(0, free.length - 1)];
          const archId = archByTier[tier][DICE.randInt(0, archByTier[tier].length - 1)];
          const inst = STATE.createEnemyInstance(archId, spot.x, spot.y);
          state.enemies.push(inst);
          STATE.addLog(`A new ${tier.toUpperCase()} monster (${inst.name}) emerges!`, 'system');
        }
      }
    }
  }

  // ==================== TURN LIFECYCLE ====================
  function prepareUnitTurn(state, unit) {
    if (!unit) return [];
    unit.hasAction = true;
    unit.hasBonusAction = true;
    unit.usedQuickJabThisTurn = false;
    unit.usedDeathdealerStunThisTurn = false;
    unit.rolledMove = false;
    unit.movementLeft = unit.team === 'enemy' ? unit.speed : 0; // Players MUST roll 2d6!
    unit.lastRoll2d6 = null;
    removeStatus(unit, 'dodging');

    for (const k of Object.keys(unit.cooldowns || {})) {
      unit.cooldowns[k] -= 1;
      if (unit.cooldowns[k] <= 0) delete unit.cooldowns[k];
    }

    const events = [];
    if (isAlive(unit)) {
      if (Array.isArray(unit.burnStacks) && unit.burnStacks.length > 0) {
        const stackDmg = unit.burnStacks.reduce((s, b) => s + (b.dmg || 1), 0);
        unit.burnStacks = unit.burnStacks.map((b) => ({ ...b, turns: b.turns - 1 })).filter((b) => b.turns > 0);
        applyDamage(state, unit, stackDmg);
        events.push({ unit, text: `-${stackDmg} 🔥`, color: '#f97316' });
      }
      if (Array.isArray(unit.bleedStacks) && unit.bleedStacks.length > 0 && unit.hp > 0) {
        const bleedDmg = unit.bleedStacks.reduce((s, b) => s + (b.dmg || 1), 0);
        unit.bleedStacks = unit.bleedStacks.map((b) => ({ ...b, turns: b.turns - 1 })).filter((b) => b.turns > 0);
        applyDamage(state, unit, bleedDmg);
        events.push({ unit, text: `-${bleedDmg} 🩸`, color: '#e11d48' });
      }
      if (hasStatus(unit, 'burning') && unit.hp > 0) {
        const bSt = getStatus(unit, 'burning');
        const dmg = bSt?.dmgPerTurn !== undefined ? bSt.dmgPerTurn : DICE.rollDice('1d4').total;
        applyDamage(state, unit, dmg);
        events.push({ unit, text: `-${dmg} 🔥`, color: '#f97316' });
      }
      if (hasStatus(unit, 'bleeding') && unit.hp > 0) {
        const bl = getStatus(unit, 'bleeding');
        const dmg = bl?.dmgPerTurn !== undefined ? bl.dmgPerTurn : 3;
        applyDamage(state, unit, dmg);
        events.push({ unit, text: `-${dmg} 🩸`, color: '#e11d48' });
      }
      if (hasStatus(unit, 'poisoned') && unit.hp > 0) {
        applyDamage(state, unit, 2);
        events.push({ unit, text: `-2 ☠`, color: '#84cc16' });
      }
    }

    unit.statuses = (unit.statuses || []).map((s) => ((s.id === 'crippled' || s.id === 'malice' || s.id === 'rogue_dodge' || s.id === 'battle_rage') ? s : { ...s, duration: s.duration - 1 })).filter((s) => s.duration > 0);
    if (!hasStatus(unit, 'blocking') && (unit.shieldArmor || 0) > 0) unit.shieldArmor = 0;
    return events;
  }

  function applyTurnEndRecovery(state, endingPlayer) {
    if (!endingPlayer || endingPlayer.team !== 'player') return;
    // Injured enemies recover 25% of max HP after each player's turn
    for (const enemy of state.enemies || []) {
      if (enemy.hp > 0 && enemy.hp < enemy.maxHp) {
        const heal = Math.ceil(enemy.maxHp * 0.25);
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + heal);
      }
    }
    // Every OTHER player recovers 25% of Stamina and Dexterity only (HP, Mana, Spirit, Focus, Corruption do not auto-restore)
    for (const p of state.party || []) {
      if (p.uid === endingPlayer.uid || p.needsRespawn || p.hp <= 0) continue;
      if (p.usesStamina && p.stamina < p.maxStamina) p.stamina = Math.min(p.maxStamina, p.stamina + Math.ceil(p.maxStamina * 0.25));
      if (p.usesDex && p.dex < p.maxDex) p.dex = Math.min(p.maxDex, p.dex + Math.ceil(p.maxDex * 0.25));
    }
  }

  function moveMonstersRandomly(state, steps = 3) {
    let firstAmbush = null;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const enemy of state.enemies || []) {
      if (!enemy || enemy.hp <= 0 || enemy.isBoss) continue;
      for (let s = 0; s < steps; s++) {
        // Shuffle orthogonal directions
        const shuffled = [...dirs].sort(() => Math.random() - 0.5);
        let moved = false;
        for (const [dx, dy] of shuffled) {
          const nx = enemy.x + dx;
          const ny = enemy.y + dy;
          if (!isTileWalkable(state.floor, nx, ny)) continue;
          if (isInSafeZone(state.floor, nx, ny)) continue;
          if (unitAt(state, nx, ny, enemy.uid)) continue;
          enemy.x = nx;
          enemy.y = ny;
          moved = true;
          break;
        }
        if (!moved) break;
        // Check if this monster moved adjacent to any living player outside safe zones
        const adjHero = (state.party || []).find((p) =>
          p.hp > 0 && !p.needsRespawn && !unitInSafeZone(state, p) && distChebyshev(enemy.x, enemy.y, p.x, p.y) <= 1
        );
        if (adjHero) {
          if (!firstAmbush) firstAmbush = { hero: adjHero, monster: enemy };
          break;
        }
      }
    }
    return firstAmbush;
  }

  function advanceTurn(state) {
    if (!state.initiativeOrder.length || state.screen === 'victory') return null;
    const endingUnit = STATE.getUnitById(state.initiativeOrder[state.turnIndex]);
    if (endingUnit && endingUnit.team === 'player') {
      tickShopPotionRestock(endingUnit);
      applyTurnEndRecovery(state, endingUnit);
    }
    let roundEnded = false;
    let guard = 0;
    while (guard++ < state.initiativeOrder.length + 4) {
      state.turnIndex += 1;
      if (state.turnIndex >= state.initiativeOrder.length) {
        state.turnIndex = 0;
        state.round += 1;
        roundEnded = true;
        STATE.addLog(`— Round ${state.round} —`, 'system');
        if (state.round % 2 === 0) respawnMissingMonsters(state);
      }
      const next = STATE.getUnitById(state.initiativeOrder[state.turnIndex]);
      if (!next) continue;
      if (next.team === 'enemy' && next.hp <= 0) continue;
      const events = prepareUnitTurn(state, next);
      return { unit: next, events, roundEnded };
    }
    return null;
  }

  window.Emberfall.ENGINE = {
    hasStatus,
    getStatus,
    addStatus,
    removeStatus,
    getItemData,
    getWeapon,
    getEquipBonus,
    getResourceWeaponBonus,
    getBaseWeaponDamage,
    getClassGearSlots,
    getSetBonus,
    canClassUseItem,
    getAbilityCost,
    hasEquipFlag,
    countEquippedEpics,
    resolveAbilityForHero,
    recalcDerivedPools,
    refillHeroPools,
    getHeroShopPotionState,
    tickShopPotionRestock,
    getZoneShopStockForHero,
    hasStamina,
    spendStamina,
    hasSpirit,
    spendSpirit,
    restoreSpirit,
    hasMana,
    spendMana,
    restoreMana,
    hasDex,
    spendDex,
    restoreDex,
    hasCorruption,
    spendCorruption,
    restoreCorruption,
    hasFocus,
    spendFocus,
    restoreFocus,
    getHunterWolfTier,
    getWizardMaxMagicArmor,
    getHolyArmorMax,
    drainUnitResource,
    cleanseNegativeStatuses,
    getNecroLifesteal,
    spawnReplacementMonster,
    getUnitAC,
    getSpellDC,
    getSpellAttackBonus,
    getSkillBonus,
    getAttackBonus,
    isAlive,
    getSafeZoneAt,
    isInSafeZone,
    unitInSafeZone,
    canAttackTarget,
    tileAt,
    isTileWalkable,
    isTileCover,
    distChebyshev,
    distEuclidean,
    unitAt,
    hasLineOfSight,
    hasHalfCover,
    getReachableTiles,
    reconstructPath,
    startArena,
    rollMonsterLoot,
    spawnLootDrop,
    collectLootAt,
    applyDamage,
    applyHealing,
    resolveAttack,
    resolveSavingThrow,
    hasSpellSlot,
    spendSpellSlot,
    restoreManaSlots,
    restoreStamina,
    restoreActiveResource,
    applyLevelUp,
    respawnPlayerAtCorner,
    respawnMissingMonsters,
    moveMonstersRandomly,
    prepareUnitTurn,
    advanceTurn,
  };
})();
