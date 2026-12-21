(function () {
  window.Emberfall = window.Emberfall || {};

  const { ENGINE, DICE, STATE } = window.Emberfall;

  // Monsters stay in place on the board and only fight back inside a Duel when attacked!
  function chooseEnemyActions() {
    return { movePath: [], action: null };
  }

  function executeEnemyAction(state, enemy, action) {
    if (!action) return null;

    if (action.kind === 'aoe') {
      const sp = action.spell;
      enemy.cooldowns.aoeSpell = sp.cooldown || 3;
      STATE.addLog(`${enemy.name} casts ${sp.name}!`, 'spell', `Save ${sp.saveAbility} DC ${sp.dc} • ${sp.dice} ${sp.type}`);
      const results = [];
      for (const h of state.party) {
        if (!ENGINE.isAlive(h) || ENGINE.unitInSafeZone(state, h)) continue;
        if (ENGINE.distChebyshev(action.center.x, action.center.y, h.x, h.y) <= sp.radius) {
          const save = ENGINE.resolveSavingThrow(h, sp.saveAbility, sp.dc);
          const dmgRoll = DICE.rollDice(sp.dice);
          const amt = save.success ? Math.floor(dmgRoll.total / 2) : dmgRoll.total;
          const dealt = ENGINE.applyDamage(state, h, amt, enemy);
          if (!save.success && sp.inflict && h.hp > 0) ENGINE.addStatus(h, sp.inflict, 2);
          results.push({ target: h, damage: dealt, saved: save.success });
        }
      }
      return { kind: 'aoe', center: action.center, radius: sp.radius, color: enemy.isBoss ? '#ef4444' : '#c084fc', results };
    }

    if (action.kind === 'attack') {
      const res = ENGINE.resolveAttack(state, enemy, action.target, {
        weapon: action.weapon,
        label: action.weapon.name,
        dice: action.weapon.dice,
        inflictStatus: action.weapon.inflict || null,
        saveAbility: action.weapon.saveAbility || 'CON',
        saveDC: 12,
      });
      return { kind: 'attack', target: action.target, isRanged: action.isRanged, res };
    }

    return null;
  }

  window.Emberfall.AI = {
    chooseEnemyActions,
    executeEnemyAction,
  };
})();
