(function () {
  window.Emberfall = window.Emberfall || {};

  const SAVE_KEY_PREFIX = 'emberfall_ffa_v2_slot_';
  const SAVE_SLOTS = 3;

  const listeners = new Set();

  function emit(event, payload) {
    listeners.forEach((fn) => {
      try { fn(event, payload); } catch (e) { console.error(e); }
    });
  }

  function on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function uid(prefix = 'id') {
    return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function createHero({ name, race, classId, baseStats, color }) {
    const { RULES, DICE } = window.Emberfall;
    const raceData = RULES.RACES[race] || RULES.RACES.human;
    const classData = RULES.CLASSES[classId] || RULES.CLASSES.fighter;

    const stats = {};
    for (const ab of RULES.ABILITIES) {
      const base = (baseStats && baseStats[ab]) ?? classData.recommended[ab] ?? 10;
      const bonus = raceData.bonuses[ab] || 0;
      stats[ab] = base + bonus;
    }

    const conMod = DICE.abilityMod(stats.CON);
    const equipment = {
      weapon: classData.startingWeapon || null,
      secondary: classData.startingSecondary || null,
      armor: classData.startingArmor || null,
      helmet: classData.startingHelmet || null,
      boots: classData.startingBoots || null,
      gloves: classData.startingGloves || null,
      amulet: classData.startingAmulet || null,
      ring: classData.startingRing || null,
      shield: classData.startingShield || null,
    };

    const weaponItem = RULES.ITEMS[equipment.weapon];
    const armorItem = RULES.ITEMS[equipment.armor];
    const helmetItem = RULES.ITEMS[equipment.helmet];
    const bootsItem = RULES.ITEMS[equipment.boots];
    const glovesItem = RULES.ITEMS[equipment.gloves];
    const amuletItem = RULES.ITEMS[equipment.amulet];
    const ringItem = RULES.ITEMS[equipment.ring];
    const gearItems = [weaponItem, armorItem, helmetItem, bootsItem, glovesItem, amuletItem, ringItem];
    const equipHpBonus = gearItems.reduce((s, it) => s + (it?.bonusHp || 0), 0);
    const equipStaminaBonus = gearItems.reduce((s, it) => s + (it?.bonusStamina || 0), 0);
    const equipSpiritBonus = gearItems.reduce((s, it) => s + (it?.bonusSpirit || 0), 0);
    const equipManaBonus = gearItems.reduce((s, it) => s + (it?.bonusMana || 0), 0);
    const equipDexBonus = gearItems.reduce((s, it) => s + (it?.bonusDex || 0), 0);
    const equipCorrBonus = gearItems.reduce((s, it) => s + (it?.bonusCorruption || 0), 0);
    const equipFocusBonus = gearItems.reduce((s, it) => s + (it?.bonusFocus || 0), 0);

    const baseHp = classData.fixedBaseHp !== undefined
      ? classData.fixedBaseHp
      : Math.max(10, classData.hitDie + conMod + 6 + (raceData.bonusHpPerLevel || 0));
    const maxHp = baseHp + equipHpBonus;

    const usesStamina = !!classData.usesStamina;
    const baseStamina = usesStamina ? (classData.baseStamina || 10) : 0;
    const maxStamina = usesStamina ? baseStamina + equipStaminaBonus : 0;

    const usesSpirit = !!classData.usesSpirit;
    const baseSpirit = usesSpirit ? (classData.baseSpirit || 10) : 0;
    const maxSpirit = usesSpirit ? baseSpirit + equipSpiritBonus : 0;

    const usesMana = !!classData.usesMana;
    const baseMana = usesMana ? (classData.baseMana || 10) : 0;
    const maxMana = usesMana ? baseMana + equipManaBonus : 0;

    const usesDex = !!classData.usesDex;
    const baseDex = usesDex ? (classData.baseDex || 10) : 0;
    const maxDex = usesDex ? baseDex + equipDexBonus : 0;

    const usesCorruption = !!classData.usesCorruption;
    const baseCorruption = usesCorruption ? (classData.baseCorruption || 10) : 0;
    const maxCorruption = usesCorruption ? baseCorruption + equipCorrBonus : 0;

    const usesFocus = !!classData.usesFocus;
    const baseFocus = usesFocus ? (classData.baseFocus || 10) : 0;
    const maxFocus = usesFocus ? baseFocus + equipFocusBonus : 0;

    const maxSpellSlots = deepClone(classData.spellSlotsByLevel[1] || {});
    const spellSlots = deepClone(maxSpellSlots);

    const inventory = (classData.startingItems || []).map((itemId) => ({
      uid: uid('itm'),
      id: itemId,
    }));

    return {
      uid: uid('hero'),
      team: 'player',
      name: (name || classData.name).trim() || classData.name,
      race,
      classId,
      color: color || classData.color,
      icon: classData.icon,
      level: 1,
      xp: 0,
      gold: race === 'human' ? 50 : 40, // INDIVIDUAL gold!
      stats,
      baseMaxHp: baseHp,
      maxHp,
      hp: maxHp,
      usesStamina,
      baseMaxStamina: baseStamina,
      maxStamina,
      stamina: maxStamina,
      usesSpirit,
      baseMaxSpirit: baseSpirit,
      maxSpirit,
      spirit: maxSpirit,
      usesMana,
      baseMaxMana: baseMana,
      maxMana,
      mana: maxMana,
      usesDex,
      baseMaxDex: baseDex,
      maxDex,
      dex: maxDex,
      usesCorruption,
      baseMaxCorruption: baseCorruption,
      maxCorruption,
      corruption: maxCorruption,
      usesFocus,
      baseMaxFocus: baseFocus,
      maxFocus,
      focus: maxFocus,
      wolves: [],
      maxSpellSlots,
      spellSlots,
      abilities: [...(classData.abilitiesByLevel[1] || [])],
      equipment,
      inventory, // INDIVIDUAL backpack!
      shopPotionLimits: {}, // Per-player 3-buy potion stock & 3-turn restock timers
      statuses: [],
      cooldowns: {},
      pendingLevelUp: false,
      needsRespawn: false,
      x: 0,
      y: 0,
      movementLeft: 0,
      rolledMove: false,
      lastRoll2d6: null,
      hasAction: true,
      hasBonusAction: true,
      monsterKills: 0,
      playerKills: 0,
      deaths: 0,
    };
  }

  function createEnemyInstance(archetypeId, x, y, suffix = '') {
    const { RULES } = window.Emberfall;
    const arch = RULES.ENEMIES[archetypeId];
    if (!arch) throw new Error(`Unknown enemy archetype: ${archetypeId}`);
    return {
      uid: uid('enemy'),
      team: 'enemy',
      archetypeId,
      name: arch.isBoss ? arch.name : `${arch.name}${suffix ? ` ${suffix}` : ''}`,
      tier: arch.tier || 'green',
      type: arch.type,
      isBoss: !!arch.isBoss,
      icon: arch.icon,
      color: arch.color,
      aggro: arch.aggro || 5,
      stats: deepClone(arch.stats),
      maxHp: arch.maxHp,
      hp: arch.maxHp,
      ac: arch.ac,
      speed: arch.speed,
      xp: arch.xp,
      attack: arch.attack,
      ranged: arch.ranged || null,
      aoeSpell: arch.aoeSpell || null,
      aiRole: arch.aiRole,
      statuses: [],
      cooldowns: {},
      x,
      y,
      movementLeft: arch.speed,
      hasAction: true,
      hasBonusAction: true,
    };
  }

  function createInitialState() {
    return {
      version: 2,
      mode: 'ffa',
      screen: 'title', // 'title' | 'create' | 'play' | 'victory'
      party: [],
      floor: null, // open arena copy
      enemies: [],
      groundLoot: [], // [{ uid, x, y, gold, items: [itemId], tier, label }]
      evilWizardUid: null,
      initiativeOrder: [],
      turnIndex: 0,
      round: 1,
      winnerUid: null,
      log: [],
      settings: {
        sound: true,
        fastDice: false,
        showPassBanner: true,
      },
      savedSlot: 1,
      timestamp: Date.now(),
    };
  }

  let state = createInitialState();

  function getState() {
    return state;
  }

  function setState(newState) {
    state = newState;
    emit('stateChanged', state);
  }

  function resetState() {
    state = createInitialState();
    emit('stateChanged', state);
  }

  function getUnitById(unitId) {
    return state.party.find((u) => u.uid === unitId)
      || state.enemies.find((u) => u.uid === unitId)
      || null;
  }

  function getEvilWizard() {
    return state.enemies.find((e) => e.uid === state.evilWizardUid || e.isBoss) || null;
  }

  function getAllUnits() {
    return [...state.party, ...state.enemies];
  }

  function getActiveUnit() {
    if (!state.initiativeOrder.length) return null;
    return getUnitById(state.initiativeOrder[state.turnIndex]);
  }

  function addLog(text, kind = 'info', detail = null) {
    const entry = {
      id: uid('log'),
      round: state.round,
      text,
      kind,
      detail,
      ts: Date.now(),
    };
    state.log.push(entry);
    if (state.log.length > 260) state.log.shift();
    emit('log', entry);
    return entry;
  }

  function saveToSlot(slot = state.savedSlot || 1) {
    try {
      state.savedSlot = slot;
      state.timestamp = Date.now();
      localStorage.setItem(`${SAVE_KEY_PREFIX}${slot}`, JSON.stringify(state));
      emit('saved', { slot });
      return true;
    } catch (e) {
      console.error('Save failed', e);
      return false;
    }
  }

  function loadFromSlot(slot) {
    try {
      const raw = localStorage.getItem(`${SAVE_KEY_PREFIX}${slot}`);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.party) || parsed.version !== 2) return false;
      state = parsed;
      emit('stateChanged', state);
      emit('loaded', { slot });
      return true;
    } catch (e) {
      console.error('Load failed', e);
      return false;
    }
  }

  function deleteSlot(slot) {
    localStorage.removeItem(`${SAVE_KEY_PREFIX}${slot}`);
    emit('savesChanged', {});
  }

  function getSaveSummaries() {
    const list = [];
    for (let s = 1; s <= SAVE_SLOTS; s++) {
      try {
        const raw = localStorage.getItem(`${SAVE_KEY_PREFIX}${s}`);
        if (!raw) list.push({ slot: s, empty: true });
        else {
          const parsed = JSON.parse(raw);
          list.push({
            slot: s,
            empty: false,
            partyNames: (parsed.party || []).map((p) => `${p.name} (L${p.level}, ${p.gold}g)`).join(', '),
            round: parsed.round || 1,
            timestamp: parsed.timestamp || 0,
          });
        }
      } catch {
        list.push({ slot: s, empty: true });
      }
    }
    return list;
  }

  function exportSaveJSON() {
    return JSON.stringify(state, null, 2);
  }

  function importSaveJSON(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || !Array.isArray(parsed.party) || !parsed.party.length) {
      throw new Error('Invalid save file format.');
    }
    state = parsed;
    emit('stateChanged', state);
    return true;
  }

  window.Emberfall.STATE = {
    SAVE_SLOTS,
    uid,
    deepClone,
    createHero,
    createEnemyInstance,
    createInitialState,
    getState,
    setState,
    resetState,
    getUnitById,
    getEvilWizard,
    getAllUnits,
    getActiveUnit,
    addLog,
    on,
    emit,
    saveToSlot,
    loadFromSlot,
    deleteSlot,
    getSaveSummaries,
    exportSaveJSON,
    importSaveJSON,
  };
})();
