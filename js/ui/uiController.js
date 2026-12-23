(function () {
  window.Emberfall = window.Emberfall || {};

  const { RULES, DICE, STATE, ENGINE, AI, AUDIO, PEER } = window.Emberfall;
  const SWATCH_COLORS = ['#f97316', '#4ade80', '#60a5fa', '#facc15', '#c084fc', '#f472b6', '#38bdf8', '#e11d48'];

  let applyingRemote = false;
  let syncTimer = null;
  let modalOpenedAt = 0;
  let onlineDuelSpectator = null; // { leftName, rightName } when watching someone else fight

  function isOnline() { return !!(PEER && PEER.isActive() && PEER.getInfo().matchStarted); }
  function getLocalHeroUid() { return PEER ? PEER.getInfo().localHeroUid : null; }
  function isMyTurn(active) {
    if (!isOnline()) return true;
    if (!active || active.team !== 'player') return false;
    return active.uid === getLocalHeroUid();
  }
  function isMyDuelTurn() {
    if (!isOnline()) return true;
    return !!(duel && duel.hero && duel.hero.uid === getLocalHeroUid());
  }
  function serializeDuel() {
    if (!duel) return null;
    return {
      pvp: !!duel.pvp,
      isAmbush: !!duel.isAmbush,
      leftUid: duel.left?.uid || null,
      rightUid: duel.right?.uid || null,
      heroUid: duel.hero?.uid || null,
      monsterUid: duel.monster?.uid || null,
      turnSide: duel.turnSide,
      round: duel.round,
      log: (duel.log || []).slice(-18),
      busy: !!duel.busy,
      ended: duel.ended || null,
      lootSummary: duel.lootSummary || null,
    };
  }
  function deserializeDuel(snap) {
    if (!snap) return null;
    const left = STATE.getUnitById(snap.leftUid);
    const right = STATE.getUnitById(snap.rightUid);
    const hero = STATE.getUnitById(snap.heroUid);
    const monster = STATE.getUnitById(snap.monsterUid);
    if (!hero || !monster) return null;
    return {
      pvp: !!snap.pvp,
      isAmbush: !!snap.isAmbush,
      left: left || hero,
      right: right || monster,
      hero,
      monster,
      turnSide: snap.turnSide || 'left',
      round: snap.round || 1,
      log: Array.isArray(snap.log) ? snap.log : [],
      busy: !!snap.busy,
      ended: snap.ended || null,
      flashLeft: '', flashRight: '', flashHero: '', flashMonster: '',
      lootSummary: snap.lootSummary || null,
    };
  }
  function broadcastOnlineNow() {
    if (applyingRemote || !isOnline()) return;
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    PEER.broadcastState(STATE.getState(), serializeDuel());
  }
  function scheduleOnlineBroadcast() {
    if (applyingRemote || !isOnline()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (!applyingRemote && isOnline()) {
        PEER.broadcastState(STATE.getState(), serializeDuel());
      }
    }, 35);
  }
  function applyRemoteSync(payload) {
    if (!payload || !payload.state) return;
    applyingRemote = true;
    try {
      STATE.setState(payload.state);
      const myUid = getLocalHeroUid();
      const dSnap = payload.duel;
      if (dSnap) {
        const reconstructed = deserializeDuel(dSnap);
        const iAmInDuel = reconstructed && (reconstructed.left?.uid === myUid || reconstructed.right?.uid === myUid);
        if (iAmInDuel) {
          onlineDuelSpectator = null;
          duel = reconstructed;
          $('duel-overlay').classList.remove('hidden');
          renderDuel();
        } else {
          duel = null;
          $('duel-overlay').classList.add('hidden');
          onlineDuelSpectator = reconstructed ? { leftName: reconstructed.left.name, rightName: reconstructed.right.name } : null;
        }
      } else {
        duel = null;
        onlineDuelSpectator = null;
        $('duel-overlay').classList.add('hidden');
      }
      if (renderer) renderer.syncVisualPositions(STATE.getAllUnits(), false);
      refreshAllUI();
      const cur = STATE.getActiveUnit();
      if (cur && cur.team === 'player' && cur.uid === myUid && cur.needsRespawn && !duel) {
        openRespawnModal(cur);
      }
    } finally {
      applyingRemote = false;
    }
  }

  let renderer = null;
  let activeDrawerTab = 'sheet';
  let inspectedUnitUid = null;
  let selectedMode = 'move'; // 'move' | 'attack' | 'spell' | 'item'
  let selectedAbilityId = null;
  let selectedItemRef = null;
  let activePopover = null; // 'spells' | 'items' | null
  let isBusy = false;
  let passTimer = null;
  let diceTimer = null;
  let reachableCache = { reachable: {}, parent: {}, dist: {} };
  let duel = null; // Active fight-to-the-finish Duel state

  let creatorDraft = [];
  let creatorSelectedIdx = 0;

  function $(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function slotLabel(s) {
    return ({ weapon: 'Weapon', armor: 'Armor', helmet: 'Helmet', boots: 'Boots', gloves: 'Gloves', amulet: 'Amulet', ring: 'Ring', shield: 'Shield', consumable: 'Item', misc: 'Loot' }[s] || String(s || 'Item').toUpperCase());
  }

  function rarityColor(item) {
    return (item && RULES.RARITIES[item.rarity]?.color) || '#cbd5e1';
  }

  function init() {
    seedEmbers();
    bindStaticControls();
    const canvas = $('game-canvas');
    renderer = new window.Emberfall.TacticalRenderer(canvas, {
      onHoverTile: handleHoverTile,
      onClickTile: handleClickTile,
      onRightClick: () => resetToMoveMode(),
    });
    renderer.start();
    showScreen('title');

    let wasNarrow = window.innerWidth <= 980;
    window.addEventListener('resize', () => {
      const isNarrow = window.innerWidth <= 980;
      if (isNarrow && !wasNarrow) $('side-drawer')?.classList.add('hidden');
      wasNarrow = isNarrow;
    });

    STATE.on((ev) => {
      if (ev === 'log' && activeDrawerTab === 'log') renderDrawer();
      else if (ev === 'saved') showDiceToast('✓', 'Game Saved', `Slot ${STATE.getState().savedSlot}`, 'normal', 1100);
    });

    if (PEER) {
      PEER.on((ev, payload) => {
        if (ev === 'lobby_update') {
          if ($('online-lobby-list')) renderOnlineLobbyList(payload.roomCode, payload.players);
        } else if (ev === 'signal_status') {
          const badge = $('ol-signal-status');
          if (badge) {
            if (payload.status === 'online') { badge.textContent = '🟢 Room Live'; badge.style.color = '#4ade80'; badge.style.borderColor = 'rgba(74,222,128,0.45)'; }
            else if (payload.status === 'reconnecting') { badge.textContent = '🟡 Reconnecting…'; badge.style.color = '#facc15'; badge.style.borderColor = 'rgba(250,204,21,0.45)'; }
            else { badge.textContent = '🔴 Offline'; badge.style.color = '#f87171'; badge.style.borderColor = 'rgba(248,113,113,0.45)'; }
          }
        } else if (ev === 'game_start') {
          applyingRemote = true;
          try {
            closeModal();
            STATE.setState(payload.state);
            showScreen('play');
            const myHero = STATE.getUnitById(payload.localHeroUid);
            if (myHero) renderer.centerOnTile(myHero.x, myHero.y);
            refreshAllUI();
          } finally {
            applyingRemote = false;
          }
          showDiceToast('🌐', `Room ${PEER.getInfo().roomCode}`, 'Online match started!', 'crit', 1600);
        } else if (ev === 'state_sync') {
          applyRemoteSync(payload);
        } else if (ev === 'disconnected') {
          showDiceToast('!', 'Host Left', payload?.message || 'Disconnected from room.', 'fail', 2400);
        } else if (ev === 'error') {
          showDiceToast('!', 'Online Error', payload?.message || 'Network error.', 'fail', 2400);
        }
      });

      // Auto-open Join modal when opening an invite link (?room=XXXX)
      try {
        const inviteCode = new URLSearchParams(window.location.search).get('room');
        if (inviteCode && inviteCode.trim().length === 4) {
          setTimeout(() => openOnlineModal(inviteCode.trim().toUpperCase()), 180);
        }
      } catch {}
    }
  }

  function seedEmbers() {
    const field = $('ember-field');
    if (!field) return;
    field.innerHTML = '';
    for (let i = 0; i < 28; i++) {
      const el = document.createElement('div');
      el.className = 'ember';
      el.style.left = `${Math.random() * 100}%`;
      el.style.animationDuration = `${6 + Math.random() * 9}s`;
      el.style.animationDelay = `${Math.random() * 8}s`;
      const s = 2 + Math.random() * 4;
      el.style.width = `${s}px`;
      el.style.height = `${s}px`;
      field.appendChild(el);
    }
  }

  function showScreen(name) {
    ['title', 'create', 'play', 'end'].forEach((s) => {
      const el = $(`screen-${s}`);
      if (el) el.classList.toggle('hidden', s !== name);
    });
    if (name === 'play' && window.innerWidth <= 980) {
      $('side-drawer')?.classList.add('hidden');
    }
    if (name === 'play' && renderer) {
      setTimeout(() => {
        renderer.resize();
        renderer.fitBoardIfNeeded(false);
        renderer.syncVisualPositions(STATE.getAllUnits(), true);
        refreshAllUI();
      }, 30);
    }
  }

  function bindStaticControls() {
    $('btn-title-quick').addEventListener('click', () => { AUDIO.click(); startQuickFFA(); });
    $('btn-title-create').addEventListener('click', () => { AUDIO.click(); openPartyCreator(); });
    const onlineBtn = $('btn-title-online');
    if (onlineBtn) onlineBtn.addEventListener('click', () => { AUDIO.click(); openOnlineModal(''); });
    $('btn-title-load').addEventListener('click', () => { AUDIO.click(); openSaveModal('load'); });
    $('btn-title-import').addEventListener('click', () => { AUDIO.click(); $('import-file-input').click(); });
    $('btn-title-help').addEventListener('click', () => { AUDIO.click(); openHelpModal(); });

    $('btn-create-back').addEventListener('click', () => { AUDIO.click(); showScreen('title'); });
    $('btn-create-preset').addEventListener('click', () => { AUDIO.click(); loadPresetIntoCreator(); });
    $('btn-create-begin').addEventListener('click', () => { AUDIO.click(); beginFromCreator(); });

    $('btn-save').addEventListener('click', () => { AUDIO.click(); openSaveModal('both'); });
    $('btn-dice-mode').addEventListener('click', () => {
      const st = STATE.getState();
      st.settings.fastDice = !st.settings.fastDice;
      $('btn-dice-mode').textContent = st.settings.fastDice ? '🎲 Fast' : '🎲 Anim';
    });
    $('btn-mute').addEventListener('click', () => {
      const st = STATE.getState();
      st.settings.sound = !st.settings.sound;
      $('btn-mute').textContent = st.settings.sound ? '🔊' : '🔇';
    });
    $('btn-help').addEventListener('click', () => { AUDIO.click(); openHelpModal(); });
    $('btn-drawer-toggle').addEventListener('click', () => {
      $('side-drawer').classList.toggle('hidden');
      setTimeout(() => renderer.resize(), 40);
    });
    $('btn-recenter').addEventListener('click', () => {
      const active = STATE.getActiveUnit();
      if (active) renderer.centerOnTile(active.x, active.y);
    });
    $('btn-fit').addEventListener('click', () => renderer.fitBoardIfNeeded(true));
    $('btn-zoom-in')?.addEventListener('click', () => renderer.zoomBy(1.25));
    $('btn-zoom-out')?.addEventListener('click', () => renderer.zoomBy(0.8));
    $('pass-banner').addEventListener('click', hidePassBanner);

    document.querySelectorAll('.drawer-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeDrawerTab = btn.dataset.tab;
        document.querySelectorAll('.drawer-tab').forEach((b) => b.classList.toggle('active', b === btn));
        renderDrawer();
      });
    });

    $('import-file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          STATE.importSaveJSON(String(reader.result));
          showScreen('play');
          refreshAllUI();
        } catch (err) {
          alert(`Could not import save: ${err.message}`);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('modal-root').addEventListener('click', (e) => {
      if (performance.now() - modalOpenedAt < 550) return; // Ignore delayed synthetic click from the tap that opened the modal
      if (e.target === $('modal-root') && !$('modal-root').dataset.locked) closeModal();
    });

    window.addEventListener('keydown', (e) => {
      if (STATE.getState().screen !== 'play') return;
      if (duel) return; // Never skip out of an active monster duel!
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        if (!$('modal-root').classList.contains('hidden') && !$('modal-root').dataset.locked) closeModal();
        else if (activePopover) { activePopover = null; renderActionBar(); }
        else resetToMoveMode();
      } else if (k === 'm') $('btn-mute').click();
      else if (k === 'r') $('btn-recenter').click();
      else if (k === '1') resetToMoveMode();
      else if (k === '2') enterAttackMode();
      else if (k === '3') togglePopover('spells');
      else if (k === '4') togglePopover('items');
      else if (k === '6') {
        const a = STATE.getActiveUnit();
        if (a && ENGINE.unitInSafeZone(STATE.getState(), a)) openCornerShopModal(a);
      } else if (k === 'd') {
        const a = STATE.getActiveUnit();
        if (a && a.team === 'player' && !a.rolledMove && !a.needsRespawn) rollMovement2d6(a);
      } else if (k === 'e' || e.code === 'Space') {
        if ($('modal-root').classList.contains('hidden')) {
          e.preventDefault();
          handleEndTurn();
        }
      }
    });
  }

  // ==================== PARTY CREATION ====================
  function makeDraftHero(preset) {
    const cls = RULES.CLASSES[preset.classId || 'fighter'];
    return {
      name: preset.name || 'Hero',
      race: preset.race || 'human',
      classId: preset.classId || 'fighter',
      color: preset.color || cls.color,
    };
  }

  function loadPresetIntoCreator() {
    creatorDraft = RULES.PRESET_PARTY.map((p) => makeDraftHero(p));
    creatorSelectedIdx = 0;
    renderPartyCreator();
  }

  function openPartyCreator() {
    loadPresetIntoCreator();
    showScreen('create');
  }

  function startQuickFFA() {
    STATE.resetState();
    const st = STATE.getState();
    st.party = RULES.PRESET_PARTY.map((p) => STATE.createHero({ ...p, baseStats: RULES.CLASSES[p.classId].recommended }));
    ENGINE.startArena(st);
    STATE.saveToSlot(1);
    showScreen('play');
    const active = STATE.getActiveUnit();
    if (active && active.team === 'player') showPassBanner(active);
  }

  function beginFromCreator() {
    if (!creatorDraft.length) return;
    STATE.resetState();
    const st = STATE.getState();
    st.party = creatorDraft.map((d) => STATE.createHero({
      name: d.name.trim() || RULES.CLASSES[d.classId].name,
      race: d.race,
      classId: d.classId,
      baseStats: d.baseStats,
      color: d.color,
    }));
    ENGINE.startArena(st);
    STATE.saveToSlot(1);
    showScreen('play');
    const active = STATE.getActiveUnit();
    if (active && active.team === 'player') showPassBanner(active);
  }

  function renderPartyCreator() {
    const d = creatorDraft[creatorSelectedIdx];
    const cls = RULES.CLASSES[d.classId];
    const race = RULES.RACES[d.race];

    let rosterHtml = `<div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:8px;">Players (${creatorDraft.length}/5)</div>`;
    creatorDraft.forEach((h, i) => {
      const hc = RULES.CLASSES[h.classId];
      rosterHtml += `
        <button class="party-slot-btn ${i === creatorSelectedIdx ? 'active' : ''}" data-slot="${i}">
          <div class="slot-avatar" style="background:${h.color}33; border-color:${h.color};">${hc.icon}</div>
          <div style="min-width:0; flex:1;">
            <div style="font-weight:700; color:var(--gold-bright);">${escapeHtml(h.name || 'Unnamed')}</div>
            <div style="font-size:11px; color:var(--text-muted);">${RULES.RACES[h.race].name} ${hc.name}</div>
          </div>
        </button>`;
    });
    if (creatorDraft.length < 5) rosterHtml += `<button id="btn-add-hero" class="btn btn-sm" style="width:100%; margin-top:4px;">+ Add Player</button>`;
    if (creatorDraft.length > 1) rosterHtml += `<button id="btn-rem-hero" class="btn btn-sm btn-danger" style="width:100%; margin-top:6px;">Remove Player</button>`;
    $('creator-roster').innerHTML = rosterHtml;

    $('creator-roster').querySelectorAll('.party-slot-btn').forEach((btn) => btn.addEventListener('click', () => {
      creatorSelectedIdx = Number(btn.dataset.slot);
      renderPartyCreator();
    }));
    const addBtn = $('btn-add-hero');
    if (addBtn) addBtn.addEventListener('click', () => {
      const unused = ['fighter', 'rogue', 'wizard', 'cleric', 'necromancer', 'hunter'].find((c) => !creatorDraft.some((h) => h.classId === c)) || 'hunter';
      creatorDraft.push(makeDraftHero({ name: `Player ${creatorDraft.length + 1}`, race: 'human', classId: unused, color: SWATCH_COLORS[creatorDraft.length % SWATCH_COLORS.length] }));
      creatorSelectedIdx = creatorDraft.length - 1;
      renderPartyCreator();
    });
    const remBtn = $('btn-rem-hero');
    if (remBtn) remBtn.addEventListener('click', () => {
      creatorDraft.splice(creatorSelectedIdx, 1);
      creatorSelectedIdx = Math.max(0, creatorSelectedIdx - 1);
      renderPartyCreator();
    });

    $('creator-editor').innerHTML = `
      <div class="form-grid">
        <div class="field"><label>Player Name</label><input id="cr-name" type="text" maxlength="16" value="${escapeHtml(d.name)}" style="width:100%;" /></div>
        <div class="field"><label>Token Color</label><div style="display:flex; gap:6px; align-items:center; height:34px;">
          ${SWATCH_COLORS.map((c) => `<div class="color-swatch ${d.color === c ? 'selected' : ''}" data-color="${c}" style="background:${c};"></div>`).join('')}
        </div></div>
      </div>
      <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:6px;">Race</div>
      <div class="choice-grid">
        ${Object.values(RULES.RACES).map((r) => `<div class="choice-card ${d.race === r.id ? 'selected' : ''}" data-race="${r.id}"><div class="c-name">${r.name}</div><div class="c-sub">${r.traits[0] || ''}</div></div>`).join('')}
      </div>
      <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:6px;">Class</div>
      <div class="choice-grid">
        ${Object.values(RULES.CLASSES).map((c) => `<div class="choice-card ${d.classId === c.id ? 'selected' : ''}" data-class="${c.id}"><div class="c-icon">${c.icon}</div><div class="c-name">${c.name}</div><div class="c-sub">${c.role}</div></div>`).join('')}
      </div>
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:4px;">
        <div style="font-size:11px; color:var(--text-muted);">${race.desc}</div>
      </div>
    `;

    $('cr-name').addEventListener('input', (e) => { d.name = e.target.value; });
    $('creator-editor').querySelectorAll('.color-swatch').forEach((sw) => sw.addEventListener('click', () => { d.color = sw.dataset.color; renderPartyCreator(); }));
    $('creator-editor').querySelectorAll('[data-race]').forEach((c) => c.addEventListener('click', () => { d.race = c.dataset.race; renderPartyCreator(); }));
    $('creator-editor').querySelectorAll('[data-class]').forEach((c) => c.addEventListener('click', () => {
      d.classId = c.dataset.class; d.color = RULES.CLASSES[d.classId].color; renderPartyCreator();
    }));

    const sample = STATE.createHero({ name: d.name, race: d.race, classId: d.classId, baseStats: d.baseStats, color: d.color });
    $('creator-preview').innerHTML = `
      <div style="display:flex; align-items:center; gap:10px; margin-bottom:10px;">
        <div class="slot-avatar" style="width:44px; height:44px; font-size:22px; background:${d.color}33; border-color:${d.color};">${cls.icon}</div>
        <div><div style="font-family:var(--font-display); font-size:18px; color:var(--gold-bright);">${escapeHtml(sample.name)}</div><div style="font-size:12px; color:var(--text-muted);">${race.name} ${cls.name}</div></div>
      </div>
      <div style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">${cls.desc}</div>
      <div class="preview-stat-row"><span>Starting HP</span><strong style="color:var(--green);">${sample.maxHp}${sample.baseMaxHp !== sample.maxHp ? ` (${sample.baseMaxHp} + ${sample.maxHp - sample.baseMaxHp} gear)` : ''}</strong></div>
      ${sample.usesStamina ? `<div class="preview-stat-row"><span>Starting Stamina</span><strong style="color:#fbbf24;">${sample.maxStamina} (${sample.baseMaxStamina} + ${sample.maxStamina - sample.baseMaxStamina} gear)</strong></div>` : ''}
      ${sample.usesSpirit ? `<div class="preview-stat-row"><span>Starting Spirit</span><strong style="color:#38bdf8;">${sample.maxSpirit} (${sample.baseMaxSpirit} + ${sample.maxSpirit - sample.baseMaxSpirit} gear)</strong></div>` : ''}
      ${sample.usesMana ? `<div class="preview-stat-row"><span>Starting Mana</span><strong style="color:#60a5fa;">${sample.maxMana} (${sample.baseMaxMana} + ${sample.maxMana - sample.baseMaxMana} gear)</strong></div>` : ''}
      ${sample.usesDex ? `<div class="preview-stat-row"><span>Starting Dexterity</span><strong style="color:#4ade80;">${sample.maxDex} (${sample.baseMaxDex} + ${sample.maxDex - sample.baseMaxDex} gear)</strong></div>` : ''}
      ${sample.usesCorruption ? `<div class="preview-stat-row"><span>Starting Corruption</span><strong style="color:#c084fc;">${sample.maxCorruption} (${sample.baseMaxCorruption} + ${sample.maxCorruption - sample.baseMaxCorruption} gear)</strong></div>` : ''}
      ${sample.usesFocus ? `<div class="preview-stat-row"><span>Starting Focus</span><strong style="color:#f59e0b;">${sample.maxFocus} (${sample.baseMaxFocus} + ${sample.maxFocus - sample.baseMaxFocus} gear)</strong></div>` : ''}
      <div class="preview-stat-row"><span>Armor Class</span><strong style="color:var(--blue);">${ENGINE.getUnitAC(sample)}</strong></div>
      <div class="preview-stat-row"><span>Starting Gold</span><strong style="color:var(--gold-bright);">${sample.gold}g</strong></div>
      <div style="margin-top:8px; font-size:11px; color:var(--text-muted);">${race.traits.map((t) => `• ${t}`).join('<br/>')}</div>
      <div style="margin-top:8px; font-size:11px;">
        <div style="color:var(--gold); text-transform:uppercase; margin-bottom:3px;">Abilities</div>
        ${sample.abilities.map((id) => {
          const ab = ENGINE.resolveAbilityForHero(sample, id);
          if (!ab) return `<div style="color:var(--text-muted);">💍 <em>(Empty Ring Slot)</em></div>`;
          const mCost = ab.manaCostHalfMax ? Math.ceil((sample.maxMana || 10) / 2) : (ab.manaCost || 0);
          const fCost = ab.focusCostAllMax ? sample.maxFocus : (ab.focusCost || 0);
          return `<div>${ab.icon} <strong>${ab.name}</strong>${ab.staminaCost ? ` <span style="color:#fbbf24;">(${ab.staminaCost} STM)</span>` : ab.dexCost ? ` <span style="color:#4ade80;">(${ab.dexCost} DEX)</span>` : ab.corruptionCost ? ` <span style="color:#c084fc;">(${ab.corruptionCost} COR)</span>` : ab.focusCostAllMax ? ` <span style="color:#f59e0b;">(MAX FOC)</span>` : fCost > 0 ? ` <span style="color:#f59e0b;">(${fCost} FOC)</span>` : mCost > 0 ? ` <span style="color:#60a5fa;">(${mCost} MP)</span>` : ab.spiritCostAll ? ` <span style="color:#38bdf8;">(ALL SPR)</span>` : ab.spiritCost ? ` <span style="color:#38bdf8;">(${ab.spiritCost} SPR)</span>` : ''}</div>`;
        }).join('')}
      </div>
    `;
  }

  // ==================== UI REFRESH ====================
  function refreshAllUI() {
    const st = STATE.getState();
    if (!st.floor) return;
    if (st.screen === 'victory') { showVictoryScreen(); return; }

    const wiz = STATE.getEvilWizard();
    $('hud-boss-text').textContent = wiz ? `🧙 Malakor: ${wiz.hp}/${wiz.maxHp} HP` : '🧙 Malakor Defeated!';
    $('hud-round').textContent = `Rnd ${st.round}`;
    $('btn-dice-mode').textContent = st.settings.fastDice ? '🎲 Fast' : '🎲 Anim';
    $('btn-mute').textContent = st.settings.sound ? '🔊' : '🔇';

    renderPlayerStrip();
    updateOverlays();
    renderActionBar();
    renderDrawer();
    const curAct = STATE.getActiveUnit();
    if (isOnline() && !applyingRemote && (isMyTurn(curAct) || isMyDuelTurn())) {
      scheduleOnlineBroadcast();
    }
  }

  function renderPlayerStrip() {
    const st = STATE.getState();
    const active = STATE.getActiveUnit();
    $('init-strip').innerHTML = st.party.map((h) => {
      const isAct = active && active.uid === h.uid;
      const safe = ENGINE.unitInSafeZone(st, h);
      return `<div class="init-chip player ${isAct ? 'active' : ''} ${h.needsRespawn ? 'down' : ''}" data-uid="${h.uid}" style="border-color:${isAct ? '#fde047' : h.color};">
        <span>${h.icon}</span>
        <span>${escapeHtml(h.name.split(' ')[0])}</span>
        <span style="color:#fde68a; font-weight:700;">${h.gold}g</span>
        <span style="font-size:10.5px; color:var(--text-muted);">L${h.level} • ${h.hp}/${h.maxHp}${safe ? ' 🛡' : ''}</span>
      </div>`;
    }).join('');
    $('init-strip').querySelectorAll('.init-chip').forEach((chip) => chip.addEventListener('click', () => {
      const u = STATE.getUnitById(chip.dataset.uid);
      if (!u) return;
      inspectedUnitUid = u.uid;
      renderer.centerOnTile(u.x, u.y);
      renderDrawer();
    }));
  }

  function rollMovement2d6(hero) {
    if (!hero || hero.rolledMove || !isMyTurn(hero)) return;
    const r = DICE.roll2d6();
    const penalty = ENGINE.hasStatus(hero, 'chilled') ? 2 : 0;
    const total = Math.max(2, r.total - penalty);
    hero.rolledMove = true;
    hero.lastRoll2d6 = r;
    hero.movementLeft = total;
    AUDIO.dice();
    showDiceToast(`${r.d1}+${r.d2}`, `Move Roll: ${total} Tiles!`, `2d6 = [${r.d1}] + [${r.d2}]${penalty ? ' - 2 Chilled' : ''}`, r.total === 12 ? 'crit' : 'normal');
    renderer.addFloat(hero.x, hero.y, `🎲 ${total} MOV!`, '#60a5fa', true);
    STATE.addLog(`${hero.name} rolls 2d6 (${r.d1}+${r.d2}${penalty ? '-2' : ''}) = ${total} movement!`, 'info');
    refreshAllUI();
  }

  function resetToMoveMode() {
    selectedMode = 'move';
    selectedAbilityId = null;
    selectedItemRef = null;
    activePopover = null;
    updateOverlays();
    renderActionBar();
  }

  function enterAttackMode() {
    const a = STATE.getActiveUnit();
    if (!a || a.team !== 'player') return;
    if (!a.hasAction) {
      AUDIO.miss();
      showDiceToast('ACT', 'No Action Left', 'You already used your Action this turn!', 'normal', 1300);
      return;
    }
    selectedMode = 'attack';
    selectedAbilityId = null;
    selectedItemRef = null;
    activePopover = null;
    AUDIO.click();
    updateOverlays();
    renderActionBar();
    const count = Object.keys(renderer.overlays.targetTiles || {}).length;
    if (count === 0) {
      showDiceToast(
        '⚔',
        'No Target in Range',
        !a.rolledMove ? 'Roll 2d6 Move first to reach an enemy!' : `Move closer (have ${a.movementLeft || 0} move left).`,
        'normal',
        1500
      );
    } else {
      showDiceToast('⚔', `${count} Target${count === 1 ? '' : 's'} Highlighted`, 'Tap a red, orange, or gold enemy to fight!', 'normal', 1200);
    }
  }

  function togglePopover(kind) {
    activePopover = activePopover === kind ? null : kind;
    AUDIO.click();
    renderActionBar();
  }

  function updateOverlays() {
    const st = STATE.getState();
    const active = STATE.getActiveUnit();
    const ov = renderer.overlays;
    ov.aoeRadius = 0;
    ov.aoeValidTiles = null;
    ov.targetTiles = {};
    ov.pathPreview = [];
    ov.reachable = {};

    if (isBusy || !active || active.team !== 'player' || !ENGINE.isAlive(active)) {
      ov.mode = 'none';
      return;
    }

    if (selectedMode === 'move') {
      ov.mode = 'move';
      reachableCache = active.movementLeft > 0 ? ENGINE.getReachableTiles(st, active, active.movementLeft, false) : { reachable: {}, parent: {}, dist: {} };
      ov.reachable = reachableCache.reachable;
    } else if (selectedMode === 'attack') {
      ov.mode = 'attack';
      const w = ENGINE.getWeapon(active);
      const range = w.range || 1;
      const freshReach = (active.rolledMove && (active.movementLeft || 0) > 0)
        ? ENGINE.getReachableTiles(st, active, active.movementLeft, false)
        : null;
      for (const u of STATE.getAllUnits()) {
        if (!ENGINE.canAttackTarget(st, active, u)) continue;
        if (ENGINE.distChebyshev(active.x, active.y, u.x, u.y) <= range && ENGINE.hasLineOfSight(st.floor, active.x, active.y, u.x, u.y)) {
          ov.targetTiles[`${u.x},${u.y}`] = u.team === 'player' ? '#fbbf24' : '#f87171';
        } else if (freshReach && findBestChargePath(st, active, u, freshReach)) {
          ov.targetTiles[`${u.x},${u.y}`] = '#fb923c';
        }
      }
    } else if (selectedMode === 'spell' && selectedAbilityId) {
      ov.mode = 'spell';
      const ab = RULES.ABILITIES_DB[selectedAbilityId];
      if (!ab) return;
      const range = ab.useWeaponRange ? (ENGINE.getWeapon(active).range || 1) : (ab.range || 1);

      if (ab.target === 'tile') {
        ov.aoeRadius = ab.aoeRadius || 0;
        ov.aoeColor = ab.color || '#fb923c';
        for (let y = 0; y < st.floor.height; y++) {
          for (let x = 0; x < st.floor.width; x++) {
            if (ENGINE.distChebyshev(active.x, active.y, x, y) <= range && ENGINE.hasLineOfSight(st.floor, active.x, active.y, x, y)) {
              if (ab.kind === 'teleport') {
                if (ENGINE.isTileWalkable(st.floor, x, y) && !ENGINE.unitAt(st, x, y)) ov.targetTiles[`${x},${y}`] = '#60a5fa';
              } else {
                ov.targetTiles[`${x},${y}`] = ab.color || '#fb923c';
              }
            }
          }
        }
        ov.aoeValidTiles = ov.targetTiles;
      } else {
        for (const u of STATE.getAllUnits()) {
          if (!ENGINE.canAttackTarget(st, active, u)) continue;
          if (ENGINE.distChebyshev(active.x, active.y, u.x, u.y) <= range && ENGINE.hasLineOfSight(st.floor, active.x, active.y, u.x, u.y)) {
            ov.targetTiles[`${u.x},${u.y}`] = ab.color || '#f87171';
          }
        }
      }
    } else if (selectedMode === 'item' && selectedItemRef?.data) {
      ov.mode = 'spell';
      const range = selectedItemRef.data.range || 5;
      for (const u of STATE.getAllUnits()) {
        if (!ENGINE.canAttackTarget(st, active, u)) continue;
        if (ENGINE.distChebyshev(active.x, active.y, u.x, u.y) <= range && ENGINE.hasLineOfSight(st.floor, active.x, active.y, u.x, u.y)) {
          ov.targetTiles[`${u.x},${u.y}`] = '#fbbf24';
        }
      }
    }
  }

  function renderActionBar() {
    const st = STATE.getState();
    const active = STATE.getActiveUnit();
    const sumEl = $('active-hero-summary');
    const btnsEl = $('action-buttons');
    const popEl = $('action-popover');

    if (!active || active.team !== 'player') {
      sumEl.innerHTML = `<div style="color:#fca5a5; font-weight:700;">⚔ ${active ? escapeHtml(active.name) : 'Enemy'}’s Turn…</div>`;
      btnsEl.innerHTML = '';
      popEl.classList.add('hidden');
      return;
    }

    if (isOnline() && !isMyTurn(active)) {
      const code = PEER.getInfo().roomCode || '';
      const spec = onlineDuelSpectator ? ` • ⚔ ${escapeHtml(onlineDuelSpectator.leftName)} vs ${escapeHtml(onlineDuelSpectator.rightName)}` : '';
      sumEl.innerHTML = `<div class="slot-avatar" style="background:${active.color}33; border-color:${active.color};">${active.icon}</div><div><div style="font-weight:700; color:#93c5fd;">🌐 Waiting for ${escapeHtml(active.name)}…</div><div style="font-size:10.5px; color:var(--text-muted);">Room ${escapeHtml(code)}${spec}</div></div>`;
      btnsEl.innerHTML = `<span class="badge" style="border:1px solid rgba(96,165,250,0.45); color:#bfdbfe;">Pan &amp; inspect freely</span>`;
      popEl.classList.add('hidden');
      return;
    }

    const cls = RULES.CLASSES[active.classId];
    const inSafe = ENGINE.unitInSafeZone(st, active);

    sumEl.innerHTML = `
      <div class="slot-avatar" style="background:${active.color}33; border-color:${active.color};">${active.icon}</div>
      <div>
        <div style="font-weight:700; color:var(--gold-bright);">${escapeHtml(active.name)} <span style="color:#fde68a;">${active.gold}g</span> ${inSafe ? '<span class="badge" style="color:#4ade80;">SAFE</span>' : ''}</div>
        <div class="resource-pips">
          <span class="pip ${active.hasAction ? 'ready-act' : ''}">ACT</span>
          <span class="pip ${active.hasBonusAction ? 'ready-bon' : ''}">BONUS</span>
          <span class="pip ${active.movementLeft > 0 ? 'ready-mov' : ''}">${active.rolledMove ? `${active.movementLeft} MOV` : 'ROLL 2d6'}</span>
          ${active.usesStamina ? `<span class="pip" style="border-color:#fbbf24; color:#fde68a;">⚡ ${active.stamina}/${active.maxStamina} STM</span>` : ''}
          ${active.usesSpirit ? `<span class="pip" style="border-color:#38bdf8; color:#bae6fd;">✨ ${active.spirit}/${active.maxSpirit} SPR</span>` : ''}
          ${active.usesMana ? `<span class="pip" style="border-color:#60a5fa; color:#bfdbfe;">💧 ${active.mana}/${active.maxMana} MP</span>` : ''}
          ${active.usesDex ? `<span class="pip" style="border-color:#4ade80; color:#bbf7d0;">🍃 ${active.dex}/${active.maxDex} DEX</span>` : ''}
          ${active.usesCorruption ? `<span class="pip" style="border-color:#c084fc; color:#f3e8ff;">💀 ${active.corruption}/${active.maxCorruption} COR</span>` : ''}
          ${active.usesFocus ? `<span class="pip" style="border-color:#f59e0b; color:#fde68a;">🎯 ${active.focus}/${active.maxFocus} FOC</span>` : ''}
          ${active.wolves?.length ? `<span class="pip" style="border-color:#a8a29e; color:#f5f5f4;">🐺 ×${active.wolves.length}</span>` : ''}
        </div>
      </div>
    `;

    btnsEl.innerHTML = `
      ${!active.rolledMove ? `<button class="roll-2d6-cta" id="act-roll2d6" title="Roll 2d6 to move (D)">🎲 Roll 2d6 Move</button>` : ''}
      <button class="act-btn ${selectedMode === 'move' ? 'selected' : ''}" id="act-move" ${active.movementLeft <= 0 ? 'disabled' : ''} title="Move (1)">
        <span class="ab-icon">👣</span><span>Move</span>
      </button>
      <button class="act-btn ${selectedMode === 'attack' ? 'selected' : ''}" id="act-attack" ${!active.hasAction ? 'disabled' : ''} title="Attack Monster, Rival, or Evil Wizard (2)">
        <span class="ab-icon">⚔</span><span>Attack</span>
      </button>
      <button class="act-btn ${selectedMode === 'spell' || activePopover === 'spells' ? 'selected' : ''}" id="act-spells" title="Abilities & Spells (3)">
        <span class="ab-icon">✦</span><span>Abilities</span>
      </button>
      <button class="act-btn ${selectedMode === 'item' || activePopover === 'items' ? 'selected' : ''}" id="act-items" title="Equipped Gear & Equippable Items (4)">
        <span class="ab-icon">🎒</span><span>Items</span>
      </button>
      <button class="act-btn" id="act-shop" ${!inSafe ? 'disabled' : ''} style="${inSafe ? 'border-color:#fde047; background:rgba(250,204,21,0.16);' : ''}" title="Buy & Sell in Corner Safe Zone (6)">
        <span class="ab-icon">🛒</span><span>Shop</span>
      </button>
      <button class="act-btn" id="act-safe-portal" ${!inSafe ? 'disabled' : ''} style="${inSafe ? 'border-color:#c4b5fd; background:rgba(139,92,246,0.18);' : ''}" title="Teleport to another Safe Zone">
        <span class="ab-icon">🌀</span><span>Portal</span>
      </button>
      <button class="btn btn-primary" id="act-end" style="padding:10px 16px; margin-left:4px;" title="End Turn (Space / E)">End Turn ▸</button>
    `;

    const rBtn = $('act-roll2d6');
    if (rBtn) rBtn.addEventListener('click', () => rollMovement2d6(active));
    $('act-move').addEventListener('click', resetToMoveMode);
    $('act-attack').addEventListener('click', enterAttackMode);
    $('act-spells').addEventListener('click', () => togglePopover('spells'));
    $('act-items').addEventListener('click', () => togglePopover('items'));
    $('act-shop').addEventListener('click', () => { if (inSafe) openCornerShopModal(active); });
    $('act-safe-portal').addEventListener('click', () => {
      if (inSafe) openSafeZonePortalModal(active, ENGINE.getSafeZoneAt(st.floor, active.x, active.y));
    });
    $('act-end').addEventListener('click', handleEndTurn);

    if (!activePopover) popEl.classList.add('hidden');
    else {
      popEl.classList.remove('hidden');
      if (activePopover === 'spells') renderSpellsPopover(popEl, active);
      else renderItemsPopover(popEl, active);
    }
  }

  function renderSpellsPopover(popEl, hero) {
    const slotText = hero.usesStamina
      ? `<span style="color:#fde68a;">⚡ Stamina: <strong>${hero.stamina}/${hero.maxStamina}</strong></span>`
      : hero.usesSpirit
        ? `<span style="color:#bae6fd;">✨ Spirit: <strong>${hero.spirit}/${hero.maxSpirit}</strong></span>`
        : hero.usesMana
          ? `<span style="color:#bfdbfe;">💧 Mana: <strong>${hero.mana}/${hero.maxMana}</strong></span>`
          : hero.usesDex
            ? `<span style="color:#bbf7d0;">🍃 Dexterity: <strong>${hero.dex}/${hero.maxDex}</strong></span>`
            : hero.usesCorruption
              ? `<span style="color:#f3e8ff;">💀 Corruption: <strong>${hero.corruption}/${hero.maxCorruption}</strong></span>`
              : hero.usesFocus
                ? `<span style="color:#fde68a;">🎯 Focus: <strong>${hero.focus}/${hero.maxFocus}</strong></span>`
                : Object.entries(hero.maxSpellSlots || {}).map(([l, m]) => `L${l}: ${hero.spellSlots[l] || 0}/${m}`).join(' • ');
    let html = `<div style="display:flex; justify-content:space-between; margin-bottom:7px;"><strong style="color:var(--gold-bright);">Abilities &amp; Spells</strong><span style="font-size:11px; color:var(--blue);">${slotText || 'Martial'}</span></div><div class="popover-grid">`;
    for (const abId of hero.abilities) {
      const ab = ENGINE.resolveAbilityForHero(hero, abId);
      if (!ab) {
        html += `<button class="spell-card" disabled><div class="sc-top"><span>💍 —</span><span class="sc-tag">EMPTY</span></div><div class="sc-desc">Equip a Ring to unlock Ability 3.</div></button>`;
        continue;
      }
      const cd = hero.cooldowns?.[ab.id] || 0;
      const exRem = ENGINE.hasEquipFlag(hero, 'exorciseRemaining');
      const sprCost = ab.spiritCostAll ? (exRem ? Math.max(1, hero.spirit || 0) : (hero.maxSpirit || 10)) : ENGINE.getAbilityCost(hero, ab.spiritCost || 0);
      const dexCost = ENGINE.getAbilityCost(hero, ab.dexCost || 0);
      const corCost = ENGINE.getAbilityCost(hero, ab.corruptionCost || 0);
      const focCost = ab.focusCostAllMax ? (ENGINE.hasEquipFlag(hero, 'wolfUsesAvailableFocus') ? Math.max(1, hero.focus || 0) : (hero.maxFocus || 10)) : ENGINE.getAbilityCost(hero, ab.focusCost || 0);
      const stmCost = ENGINE.getAbilityCost(hero, ab.staminaCost || 0);
      const manaCost = ab.manaCostHalfMax ? Math.ceil((hero.maxMana || 10) / 2) : ENGINE.getAbilityCost(hero, ab.manaCost || 0);
      const noSlot = ab.slotLevel > 0 && !ENGINE.hasSpellSlot(hero, ab.slotLevel);
      const noStam = stmCost > 0 && !ENGINE.hasStamina(hero, stmCost);
      const noDex = dexCost > 0 && !ENGINE.hasDex(hero, dexCost);
      const noCor = corCost > 0 && !ENGINE.hasCorruption(hero, corCost);
      const noFoc = focCost > 0 && !ENGINE.hasFocus(hero, focCost);
      const noSpr = sprCost > 0 && !ENGINE.hasSpirit(hero, sprCost);
      const noMana = manaCost > 0 && !ENGINE.hasMana(hero, manaCost);
      const noAct = (ab.actionType === 'action' && !hero.hasAction) || (ab.actionType === 'bonus' && !hero.hasBonusAction);
      const usedOnce = ab.oncePerRound && (hero.quickJabUsesThisTurn || 0) >= (ENGINE.hasEquipFlag(hero, 'quickJabTwicePerTurn') ? 2 : 1);
      const tag = stmCost > 0 ? `${stmCost} STM` : dexCost > 0 ? `${dexCost} DEX` : hero.usesCorruption ? `${corCost} COR` : hero.usesFocus ? `${focCost} FOC` : sprCost > 0 ? `${sprCost} SPR` : hero.usesMana ? `${manaCost} MP` : ab.slotLevel > 0 ? `L${ab.slotLevel}` : cd > 0 ? `CD ${cd}` : ab.actionType === 'bonus' ? 'BONUS' : ab.actionType === 'free' ? 'FREE' : 'ACT';
      html += `<button class="spell-card" data-ab="${abId}" ${cd > 0 || noSlot || noStam || noDex || noCor || noFoc || noSpr || noMana || noAct || usedOnce ? 'disabled' : ''}>
        <div class="sc-top"><span>${ab.icon} ${ab.name}</span><span class="sc-tag" style="${ab.staminaCost ? 'background:rgba(251,191,36,0.2);color:#fde68a;' : dexCost > 0 ? 'background:rgba(74,222,128,0.2);color:#bbf7d0;' : hero.usesCorruption ? 'background:rgba(192,132,252,0.2);color:#f3e8ff;' : hero.usesFocus ? 'background:rgba(245,158,11,0.2);color:#fde68a;' : sprCost > 0 ? 'background:rgba(56,189,248,0.2);color:#bae6fd;' : hero.usesMana ? 'background:rgba(96,165,250,0.2);color:#bfdbfe;' : ''}">${tag}</span></div>
        <div class="sc-desc">${ab.desc}${noStam ? ' <span style="color:#f87171;">(Not enough Stamina)</span>' : ''}${noDex ? ' <span style="color:#f87171;">(Not enough Dexterity)</span>' : ''}${noCor ? ' <span style="color:#f87171;">(Not enough Corruption)</span>' : ''}${noFoc ? ' <span style="color:#f87171;">(Not enough Focus)</span>' : ''}${noSpr ? ' <span style="color:#f87171;">(Not enough Spirit)</span>' : ''}${noMana ? ' <span style="color:#f87171;">(Not enough Mana)</span>' : ''}</div>
      </button>`;
    }
    html += `</div>`;
    popEl.innerHTML = html;
    popEl.querySelectorAll('[data-ab]').forEach((btn) => btn.addEventListener('click', () => {
      const abId = btn.dataset.ab;
      const ab = ENGINE.resolveAbilityForHero(hero, abId);
      if (!ab) return;
      activePopover = null;
      if (ab.kind === 'portal_escape') {
        const pCost = ab.manaCostHalfMax ? Math.ceil((hero.maxMana || 10) / 2) : ENGINE.getAbilityCost(hero, ab.manaCost || 0);
        if (pCost > 0 && !ENGINE.hasMana(hero, pCost)) {
          AUDIO.miss();
          showDiceToast('MP', 'Not Enough Mana!', `Need ${pCost} MP (have ${hero.mana || 0}).`, 'fail', 1300);
          return;
        }
        openPortalModal(hero, false, pCost);
      }
      else if (ab.target === 'self' && !(ab.kind === 'hunter_tracking_shot' && ENGINE.hasEquipFlag(hero, 'trackingShotDmg'))) executeAbilityOnTarget(hero, abId, hero, { x: hero.x, y: hero.y });
      else { selectedMode = 'spell'; selectedAbilityId = abId; selectedItemRef = null; AUDIO.click(); updateOverlays(); renderActionBar(); }
    }));
  }

  function renderItemsPopover(popEl, hero) {
    const classSlots = ENGINE.getClassGearSlots(hero.classId); // weapon + 2 armor/class slots
    const sb = ENGINE.getSetBonus(hero);
    const equippable = (hero.inventory || [])
      .map((it) => ({ uid: it.uid, id: it.id, data: RULES.ITEMS[it.id] }))
      .filter((x) => x.data && (classSlots.includes(x.data.slot) || (x.data.slot === 'boots' && hero.classId === 'hunter')) && ENGINE.canClassUseItem(hero.classId, x.data));
    const list = (hero.inventory || [])
      .map((it) => ({ uid: it.uid, id: it.id, data: RULES.ITEMS[it.id] }))
      .filter((x) => x.data && x.data.slot === 'consumable' && ENGINE.canClassUseItem(hero.classId, x.data));

    let html = `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
      <strong style="color:var(--gold-bright);">🎒 ${escapeHtml(hero.name)}’s Equipped Gear</strong>
      ${sb.label ? `<span class="badge" style="color:${sb.color}; border:1px solid ${sb.color};">${sb.label}</span>` : ''}
    </div>
    <div class="popover-grid" style="margin-bottom:10px;">
      ${classSlots.map((slot) => {
        const itId = hero.equipment[slot];
        const d = RULES.ITEMS[itId];
        return `<div class="spell-card" style="cursor:default; opacity:${d ? 1 : 0.65};">
          <div class="sc-top"><span style="color:${d ? rarityColor(d) : 'var(--text-muted)'};">${d ? `${d.icon} ${d.name}` : 'Empty'}</span><span class="sc-tag">${slotLabel(slot)}</span></div>
          <div class="sc-desc">${d ? d.desc : 'No item equipped in this slot.'}</div>
        </div>`;
      }).join('')}
    </div>`;

    html += `<div style="margin-bottom:6px;"><strong style="color:var(--gold-bright);">⇄ Available Gear for Your Slots</strong></div>`;
    if (!equippable.length) {
      html += `<div style="color:var(--text-muted); font-size:11.5px; margin-bottom:10px;">No other equippable weapons or armor in your pack.</div>`;
    } else {
      html += `<div class="popover-grid" style="margin-bottom:10px;">` + equippable.map((e) => `
        <button class="spell-card" data-eq-pop="${e.uid}">
          <div class="sc-top"><span style="color:${rarityColor(e.data)};">${e.data.icon} ${e.data.name}</span><span class="sc-tag" style="color:#86efac;">EQUIP ${slotLabel(e.data.slot).toUpperCase()}</span></div>
          <div class="sc-desc">${e.data.desc}</div>
        </button>`).join('') + `</div>`;
    }

    if (list.length) {
      html += `<div style="margin-bottom:6px;"><strong style="color:var(--gold-bright);">🧪 Consumables</strong></div>`;
      html += `<div class="popover-grid">` + list.map((e, i) => {
        const noAct = (e.data.actionType === 'action' && !hero.hasAction) || (e.data.actionType === 'bonus' && !hero.hasBonusAction);
        return `<button class="spell-card" data-it="${i}" ${noAct ? 'disabled' : ''}>
          <div class="sc-top"><span style="color:${rarityColor(e.data)};">${e.data.icon} ${e.data.name}</span><span class="sc-tag">${e.data.actionType.toUpperCase()}</span></div>
          <div class="sc-desc">${e.data.desc}</div>
        </button>`;
      }).join('') + `</div>`;
    }
    popEl.innerHTML = html;
    popEl.querySelectorAll('[data-eq-pop]').forEach((b) => b.addEventListener('click', () => {
      const idx = hero.inventory.findIndex((i) => i.uid === b.dataset.eqPop);
      if (idx < 0) return;
      const candidate = RULES.ITEMS[hero.inventory[idx].id];
      if (!candidate || !(classSlots.includes(candidate.slot) || (candidate.slot === 'boots' && hero.classId === 'hunter')) || !ENGINE.canClassUseItem(hero.classId, candidate)) {
        AUDIO.miss();
        return;
      }
      const oldId = hero.equipment[candidate.slot];
      hero.equipment[candidate.slot] = candidate.id;
      hero.inventory.splice(idx, 1);
      if (oldId) hero.inventory.push({ uid: STATE.uid('itm'), id: oldId });
      ENGINE.recalcDerivedPools(hero);
      AUDIO.loot();
      STATE.addLog(`${hero.name} equips ${candidate.name} (${slotLabel(candidate.slot)}).`, 'loot');
      renderItemsPopover(popEl, hero);
      refreshAllUI();
    }));
    popEl.querySelectorAll('[data-it]').forEach((b) => b.addEventListener('click', () => {
      const e = list[Number(b.dataset.it)];
      activePopover = null;
      if (e.data.effect === 'damage_throw') { selectedMode = 'item'; selectedItemRef = e; updateOverlays(); renderActionBar(); }
      else if (e.data.effect === 'cast_free') {
        selectedMode = 'spell'; selectedAbilityId = e.data.spellId; selectedItemRef = { freeScroll: true, uid: e.uid }; updateOverlays(); renderActionBar();
      } else if (e.data.effect === 'teleport_safe_zone') {
        openPortalModal(hero, false, 0, e.uid, 'Potion of Teleporting');
        return;
      } else if (['restore_mana', 'restore_spirit', 'restore_corruption', 'restore_stamina', 'restore_dex', 'restore_focus'].includes(e.data.effect)) {
        if (!ENGINE.canClassUseItem(hero.classId, e.data)) { AUDIO.miss(); return; }
        if (e.data.actionType === 'bonus') hero.hasBonusAction = false; else hero.hasAction = false;
        hero.inventory = hero.inventory.filter((it) => it.uid !== e.uid);
        let restored = 0; let lbl = ''; let col = '#60a5fa'; let snd = 'spell';
        if (e.data.effect === 'restore_spirit' || (e.data.effect === 'restore_mana' && hero.usesSpirit)) {
          restored = ENGINE.restoreSpirit(hero, e.data.spiritAmount || e.data.amount || 6); lbl = 'SPR'; col = '#38bdf8';
        } else if (e.data.effect === 'restore_corruption' || (e.data.effect === 'restore_mana' && hero.usesCorruption)) {
          restored = ENGINE.restoreCorruption(hero, e.data.amount || e.data.manaAmount || 6); lbl = 'COR'; col = '#c084fc';
        } else if (e.data.effect === 'restore_mana') {
          restored = ENGINE.restoreMana(hero, e.data.manaAmount || 6); lbl = 'MP'; col = '#60a5fa';
        } else if (e.data.effect === 'restore_dex' || (e.data.effect === 'restore_stamina' && hero.usesDex)) {
          restored = ENGINE.restoreDex(hero, e.data.amount || 6); lbl = 'DEX'; col = '#4ade80'; snd = 'heal';
        } else if (e.data.effect === 'restore_focus' || (e.data.effect === 'restore_stamina' && hero.usesFocus)) {
          restored = ENGINE.restoreFocus(hero, e.data.amount || 6); lbl = 'FOC'; col = '#f59e0b'; snd = 'heal';
        } else {
          restored = ENGINE.restoreStamina(hero, e.data.amount || 6); lbl = 'STM'; col = '#facc15'; snd = 'heal';
        }
        AUDIO[snd]();
        renderer.addFloat(hero.x, hero.y, `+${restored} ${lbl}`, col, true);
        STATE.addLog(`${hero.name} drinks ${e.data.name} (+${restored} ${lbl}).`, 'spell');
        resetToMoveMode();
        refreshAllUI();
      } else {
        if (e.data.actionType === 'bonus') hero.hasBonusAction = false; else hero.hasAction = false;
        hero.inventory = hero.inventory.filter((it) => it.uid !== e.uid);
        const r = DICE.rollDice(e.data.dice || '2d6+4');
        const healed = ENGINE.applyHealing(hero, r.total);
        if (e.data.effect === 'cure_poison') ENGINE.removeStatus(hero, 'poisoned');
        AUDIO.heal();
        renderer.addFloat(hero.x, hero.y, `+${healed} HP`, '#4ade80', true);
        showDiceToast(r.total, e.data.name, r.text, 'normal');
        STATE.addLog(`${hero.name} uses ${e.data.name} (+${healed} HP).`, 'heal', r.text);
        resetToMoveMode();
        refreshAllUI();
      }
    }));
  }

  // ==================== RIGHT DRAWER ====================
  function renderDrawer() {
    const body = $('drawer-body');
    const st = STATE.getState();
    if (activeDrawerTab === 'log') {
      body.innerHTML = [...st.log].reverse().slice(0, 80).map((e) => `
        <div class="log-entry ${e.kind}"><div><span style="color:var(--text-muted); font-size:10px;">[R${e.round}]</span> ${escapeHtml(e.text)}</div>${e.detail ? `<div class="log-detail">${escapeHtml(e.detail)}</div>` : ''}</div>
      `).join('');
      return;
    }

    const active = STATE.getActiveUnit();
    let unit = STATE.getUnitById(inspectedUnitUid);
    if (!unit || (unit.team === 'enemy' && unit.hp <= 0)) unit = (active && active.team === 'player') ? active : st.party[0];
    if (!unit) return;

    if (activeDrawerTab === 'bag') {
      const hero = unit.team === 'player' ? unit : st.party[0];
      let html = `<div style="display:flex; gap:4px; margin-bottom:8px; flex-wrap:wrap;">${st.party.map((h) => `<button class="btn btn-sm ${hero.uid === h.uid ? 'btn-primary' : ''}" data-p="${h.uid}">${h.icon} ${escapeHtml(h.name.split(' ')[0])}</button>`).join('')}</div>`;
      html += `<div style="display:flex; justify-content:space-between; margin-bottom:6px;"><span style="color:var(--gold); font-size:11px; text-transform:uppercase;">${escapeHtml(hero.name)}’s Pack</span><strong style="color:#fde68a;">${hero.gold}g</strong></div>`;
      if (!hero.inventory.length) html += `<div style="color:var(--text-muted); font-size:12px;">Backpack empty.</div>`;
      hero.inventory.forEach((it) => {
        const d = RULES.ITEMS[it.id];
        if (!d) return;
        const canEquipSlot = ['weapon', 'armor', 'helmet', 'boots', 'gloves', 'amulet', 'ring', 'shield'].includes(d.slot);
        const classMatch = ENGINE.canClassUseItem(hero.classId, d);
        const lockLabel = Array.isArray(d.allowedClasses)
          ? d.allowedClasses.map((c) => RULES.CLASSES[c]?.name || c).join(' / ')
          : (RULES.CLASSES[d.allowedClass]?.name || d.allowedClass || '');
        html += `<div class="item-row">
          <div class="ir-info"><div class="ir-name" style="color:${rarityColor(d)};">${d.icon} ${d.name}</div><div class="ir-desc">${d.desc} • Val ${d.value}g${!classMatch ? ` <span style="color:#f87171;">(${lockLabel} only)</span>` : ''}</div></div>
          ${canEquipSlot && active && active.uid === hero.uid ? `<button class="btn btn-sm" data-eq="${it.uid}" ${!classMatch ? 'disabled title="Only ' + lockLabel + ' can equip this"' : ''}>${classMatch ? 'Equip' : 'Locked'}</button>` : ''}
        </div>`;
      });
      body.innerHTML = html;
      body.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { inspectedUnitUid = b.dataset.p; renderDrawer(); }));
      body.querySelectorAll('[data-eq]').forEach((b) => b.addEventListener('click', () => {
        const idx = hero.inventory.findIndex((i) => i.uid === b.dataset.eq);
        if (idx < 0) return;
        const candidate = RULES.ITEMS[hero.inventory[idx].id];
        if (!ENGINE.canClassUseItem(hero.classId, candidate)) {
          AUDIO.miss();
          return;
        }
        const [item] = hero.inventory.splice(idx, 1);
        const d = RULES.ITEMS[item.id];
        const prev = hero.equipment[d.slot];
        hero.equipment[d.slot] = item.id;
        if (prev) hero.inventory.push({ uid: STATE.uid('itm'), id: prev });
        ENGINE.recalcDerivedPools(hero);
        AUDIO.click();
        STATE.addLog(`${hero.name} equips ${d.name}.`, 'info');
        refreshAllUI();
      }));
      return;
    }

    const isHero = unit.team === 'player';
    const hpPct = Math.max(0, Math.min(100, (unit.hp / Math.max(1, unit.maxHp)) * 100));
    const ac = ENGINE.getUnitAC(unit);
    let html = `
      <div style="display:flex; gap:4px; margin-bottom:10px; flex-wrap:wrap;">
        ${st.party.map((h) => `<button class="btn btn-sm ${unit.uid === h.uid ? 'btn-primary' : ''}" data-p="${h.uid}">${h.icon} ${escapeHtml(h.name.split(' ')[0])}</button>`).join('')}
      </div>
      <div class="sheet-header">
        <div class="slot-avatar" style="width:42px; height:42px; font-size:20px; background:${unit.color}33; border-color:${isHero ? unit.color : (RULES.TIER_COLORS[unit.tier] || unit.color)};">${unit.icon}</div>
        <div>
          <div style="font-family:var(--font-display); font-size:16px; color:var(--gold-bright);">${escapeHtml(unit.name)}</div>
          <div style="font-size:11.5px; color:var(--text-muted);">${isHero ? `L${unit.level} ${RULES.RACES[unit.race].name} ${RULES.CLASSES[unit.classId].name} • ${unit.gold}g` : `${(unit.tier || '').toUpperCase()} TIER ${unit.type.toUpperCase()}`}</div>
        </div>
      </div>
      <div style="display:flex; justify-content:space-between; font-size:12px;"><span>HP <strong>${unit.hp}/${unit.maxHp}</strong></span><span>AC <strong style="color:var(--blue);">${ac}</strong></span></div>
      <div class="hp-bar-lg"><div style="width:${hpPct}%;"></div></div>
      ${isHero && unit.usesStamina ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>⚡ Stamina</span><strong style="color:#fde68a;">${unit.stamina}/${unit.maxStamina}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.stamina / Math.max(1, unit.maxStamina)) * 100))}%; background:linear-gradient(90deg,#d97706,#fbbf24);"></div></div>
      ` : ''}
      ${isHero && unit.usesSpirit ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>✨ Spirit</span><strong style="color:#bae6fd;">${unit.spirit}/${unit.maxSpirit}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.spirit / Math.max(1, unit.maxSpirit)) * 100))}%; background:linear-gradient(90deg,#0284c7,#38bdf8);"></div></div>
      ` : ''}
      ${isHero && unit.usesMana ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>💧 Mana</span><strong style="color:#bfdbfe;">${unit.mana}/${unit.maxMana}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.mana / Math.max(1, unit.maxMana)) * 100))}%; background:linear-gradient(90deg,#1d4ed8,#60a5fa);"></div></div>
      ` : ''}
      ${isHero && unit.usesDex ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>🍃 Dexterity</span><strong style="color:#bbf7d0;">${unit.dex}/${unit.maxDex}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.dex / Math.max(1, unit.maxDex)) * 100))}%; background:linear-gradient(90deg,#15803d,#4ade80);"></div></div>
      ` : ''}
      ${isHero && unit.usesCorruption ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>💀 Corruption</span><strong style="color:#f3e8ff;">${unit.corruption}/${unit.maxCorruption}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.corruption / Math.max(1, unit.maxCorruption)) * 100))}%; background:linear-gradient(90deg,#7e22ce,#c084fc);"></div></div>
      ` : ''}
      ${isHero && unit.usesFocus ? `
        <div style="display:flex; justify-content:space-between; font-size:11.5px;"><span>🎯 Focus</span><strong style="color:#fde68a;">${unit.focus}/${unit.maxFocus}</strong></div>
        <div class="hp-bar-lg" style="height:9px;"><div style="width:${Math.max(0, Math.min(100, (unit.focus / Math.max(1, unit.maxFocus)) * 100))}%; background:linear-gradient(90deg,#b45309,#f59e0b);"></div></div>
      ` : ''}
      ${isHero && unit.wolves?.length ? `
        <div style="margin:4px 0; padding:5px 7px; border-radius:6px; background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.35); font-size:11px;">
          ${unit.wolves.map((wf, i) => `<div>🐺 <strong>${wf.name}${unit.wolves.length > 1 ? ` ${i + 1}` : ''}</strong>: ${wf.hp}/${wf.maxHp} HP • ${wf.dmg} dmg/t</div>`).join('')}
        </div>
      ` : ''}
    `;

    if (isHero) {
      const w = RULES.ITEMS[unit.equipment.weapon];
      const sec = RULES.ITEMS[unit.equipment.secondary];
      const arm = RULES.ITEMS[unit.equipment.armor];
      const helm = RULES.ITEMS[unit.equipment.helmet];
      const boots = RULES.ITEMS[unit.equipment.boots];
      const gloves = RULES.ITEMS[unit.equipment.gloves];
      const amulet = RULES.ITEMS[unit.equipment.amulet];
      const ring = RULES.ITEMS[unit.equipment.ring];
      const sh = RULES.ITEMS[unit.equipment.shield];
      const sb = ENGINE.getSetBonus(unit);
      html += `
        <div style="display:flex; justify-content:space-between; align-items:center; margin:8px 0 4px;">
          <span style="font-size:11px; color:var(--gold); text-transform:uppercase;">Equipped</span>
          ${sb.label ? `<span class="badge" style="color:${sb.color}; border:1px solid ${sb.color};">${sb.label}</span>` : ''}
        </div>
        <div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(w)};">${w ? `${w.icon} ${w.name}` : 'None'}</div><div class="ir-desc">${w ? (w.flatDamage !== undefined ? (() => { const resB = ENGINE.getResourceWeaponBonus(unit); const eqB = ENGINE.getEquipBonus(unit, 'bonusBaseWeaponDmg'); const tot = ENGINE.getBaseWeaponDamage(unit); const parts = [`${w.flatDamage} base`]; if (eqB > 0) parts.push(`+${eqB} gear`); if (resB > 0) parts.push(`+${resB} res`); if (w.baseDmgMult) parts.push(`×${w.baseDmgMult}`); return `Flat ${tot} dmg${parts.length > 1 ? ` (${parts.join(' ')})` : ''} • Rng ${w.range}${w.bonusMana ? ` • +${w.bonusMana} Mana` : ''}${w.bonusCorruption ? ` • +${w.bonusCorruption} COR` : ''}`; })() : `Hit ${DICE.formatMod(ENGINE.getAttackBonus(unit))} • ${w.damage} • Rng ${w.range}`) : ''}</div></div>
          ${sec && active && active.uid === unit.uid ? `<button class="btn btn-sm" id="btn-swap-w">⇄</button>` : ''}
        </div>
        <div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(arm)};">${arm ? `${arm.icon} ${arm.name}` : 'Unarmored'}</div><div class="ir-desc">${arm ? arm.desc : ''}</div></div></div>
        ${helm ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(helm)};">${helm.icon} ${helm.name}</div><div class="ir-desc">${helm.desc}</div></div></div>` : ''}
        ${boots ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(boots)};">${boots.icon} ${boots.name}</div><div class="ir-desc">${boots.desc}</div></div></div>` : ''}
        ${gloves ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(gloves)};">${gloves.icon} ${gloves.name}</div><div class="ir-desc">${gloves.desc}</div></div></div>` : ''}
        ${amulet ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(amulet)};">${amulet.icon} ${amulet.name}</div><div class="ir-desc">${amulet.desc}</div></div></div>` : ''}
        ${ring ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(ring)};">${ring.icon} ${ring.name}</div><div class="ir-desc">${ring.desc}</div></div>${active && active.uid === unit.uid ? `<button class="btn btn-sm btn-ghost" id="btn-unequip-ring" title="Unequip Ring">✕</button>` : ''}</div>` : ''}
        ${sh ? `<div class="item-row"><div class="ir-info"><div class="ir-name" style="color:${rarityColor(sh)};">${sh.icon} ${sh.name}</div><div class="ir-desc">${sh.desc}</div></div></div>` : ''}
        <div style="font-size:11px; color:var(--text-muted); margin-top:8px;">Monsters Slain: ${unit.monsterKills} • PvP KOs: ${unit.playerKills} • Deaths: ${unit.deaths}</div>
      `;
    } else {
      html += `
        <div style="font-size:11px; color:var(--gold); text-transform:uppercase; margin:8px 0 4px;">Attacks</div>
        <div class="item-row"><div class="ir-info"><div class="ir-name">⚔ ${unit.attack.name}</div><div class="ir-desc">Hit +${unit.attack.atkBonus} • ${unit.attack.dice}</div></div></div>
        ${unit.ranged ? `<div class="item-row"><div class="ir-info"><div class="ir-name">🏹 ${unit.ranged.name}</div><div class="ir-desc">Rng ${unit.ranged.range} • Hit +${unit.ranged.atkBonus} • ${unit.ranged.dice}</div></div></div>` : ''}
        ${unit.aoeSpell ? `<div class="item-row"><div class="ir-info"><div class="ir-name">☄ ${unit.aoeSpell.name}</div><div class="ir-desc">AoE rad ${unit.aoeSpell.radius} • ${unit.aoeSpell.dice}</div></div></div>` : ''}
      `;
    }
    body.innerHTML = html;
    body.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { inspectedUnitUid = b.dataset.p; renderDrawer(); }));
    const sw = $('btn-swap-w');
    if (sw) sw.addEventListener('click', () => {
      const t = unit.equipment.weapon; unit.equipment.weapon = unit.equipment.secondary; unit.equipment.secondary = t; AUDIO.click(); refreshAllUI();
    });
    const ur = $('btn-unequip-ring');
    if (ur) ur.addEventListener('click', () => {
      const old = unit.equipment.ring;
      if (!old) return;
      unit.equipment.ring = null;
      unit.inventory.push({ uid: STATE.uid('itm'), id: old });
      ENGINE.recalcDerivedPools(unit);
      AUDIO.click();
      refreshAllUI();
    });
  }

  // ==================== HOVER & CLICK ON CANVAS ====================
  function handleHoverTile(tile) {
    const st = STATE.getState();
    const chip = $('hover-chip');
    if (!st.floor || tile.x < 0 || tile.y < 0 || tile.x >= st.floor.width || tile.y >= st.floor.height) {
      chip.classList.add('hidden');
      renderer.overlays.pathPreview = [];
      return;
    }

    const active = STATE.getActiveUnit();
    if (selectedMode === 'move' && active?.team === 'player' && reachableCache.reachable[`${tile.x},${tile.y}`] !== undefined) {
      renderer.overlays.pathPreview = ENGINE.reconstructPath(reachableCache.parent, active.x, active.y, tile.x, tile.y);
      renderer.overlays.pathCost = reachableCache.reachable[`${tile.x},${tile.y}`];
    } else {
      renderer.overlays.pathPreview = [];
    }

    const u = ENGINE.unitAt(st, tile.x, tile.y);
    const sz = ENGINE.getSafeZoneAt(st.floor, tile.x, tile.y);
    const loot = st.groundLoot.find((l) => l.x === tile.x && l.y === tile.y);
    const lines = [];

    if (u) {
      const col = u.team === 'player' ? u.color : (RULES.TIER_COLORS[u.tier] || '#fff');
      lines.push(`<strong style="color:${col};">${u.icon} ${escapeHtml(u.name)}</strong>`);
      lines.push(`HP ${u.hp}/${u.maxHp} • AC ${ENGINE.getUnitAC(u)}${u.team === 'player' ? ` • ${u.gold}g` : ` • ${(u.tier || '').toUpperCase()}`}`);
      if (u.team === 'player' && ENGINE.unitInSafeZone(st, u)) lines.push(`<span style="color:#4ade80;">Protected (Safe Zone)</span>`);
    } else if (loot) {
      const names = loot.items.map((id) => RULES.ITEMS[id]?.name || id);
      lines.push(`<strong style="color:#fde047;">🎁 Dropped Loot</strong>`);
      lines.push(`${loot.gold}g${names.length ? ` + ${escapeHtml(names.join(', '))}` : ''}`);
    } else if (sz) {
      lines.push(`<strong style="color:${sz.color};">🛡 ${sz.name}</strong>`);
      lines.push(`3×3 Safe Zone • No PvP • Corner Shop`);
    } else if (ENGINE.tileAt(st.floor, tile.x, tile.y) === 'p') {
      lines.push(`<strong>Stone Pillar</strong> • Half Cover (+2 AC)`);
    }

    if (lines.length) { chip.innerHTML = lines.join('<br/>'); chip.classList.remove('hidden'); }
    else chip.classList.add('hidden');
  }

  function openBattleConfirmModal(active, targetUnit, movePath = null, moveCost = 0) {
    const isPvp = targetUnit.team === 'player';
    const col = isPvp ? targetUnit.color : (RULES.TIER_COLORS[targetUnit.tier] || '#f87171');
    const sub = isPvp
      ? `L${targetUnit.level} ${RULES.RACES[targetUnit.race].name} ${RULES.CLASSES[targetUnit.classId].name} • ${targetUnit.hp}/${targetUnit.maxHp} HP`
      : `${targetUnit.isBoss ? 'EVIL WIZARD' : `${targetUnit.tier.toUpperCase()} TIER`} • ${targetUnit.hp}/${targetUnit.maxHp} HP`;
    openModal(`
      <h3 style="color:${col};">⚔ Start Battle?</h3>
      <p style="font-size:13.5px; color:var(--text); margin:10px 0 6px;">
        Do you want to fight <strong>${escapeHtml(targetUnit.name)}</strong>?
      </p>
      <div style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">
        ${sub}${moveCost > 0 ? `<br/><span style="color:#86efac;">You will automatically move <strong>${moveCost}</strong> tile${moveCost === 1 ? '' : 's'} to engage!</span>` : ''}
      </div>
      <div class="modal-actions">
        <button class="btn" id="bc-cancel">Cancel</button>
        <button class="btn btn-primary" id="bc-yes">${moveCost > 0 ? `Yes, Move & Fight!` : 'Yes, Start Fight!'}</button>
      </div>
    `, true);
    $('bc-cancel').addEventListener('click', () => {
      if (performance.now() - modalOpenedAt < 500) return;
      closeModal();
    });
    $('bc-yes').addEventListener('click', async () => {
      if (performance.now() - modalOpenedAt < 500) return;
      const btn = $('bc-yes');
      if (btn) btn.disabled = true;
      closeModal();
      if (!active || !targetUnit || !ENGINE.isAlive(active) || !ENGINE.isAlive(targetUnit)) {
        refreshAllUI();
        return;
      }
      try {
        if (movePath && movePath.length > 0 && moveCost > 0) {
          await animateMoveUnit(active, movePath, moveCost);
        }
        if (ENGINE.isAlive(active) && ENGINE.isAlive(targetUnit)) {
          startMonsterDuel(active, targetUnit, null);
        }
      } catch (err) {
        console.error('[Start battle]', err);
        isBusy = false;
        refreshAllUI();
      }
    });
  }

  function findBestChargePath(st, active, targetUnit, precomputedReach = null) {
    if (!active.rolledMove || (active.movementLeft || 0) <= 0) return null;
    const fresh = precomputedReach || ENGINE.getReachableTiles(st, active, active.movementLeft, false);
    const reach = fresh?.reachable;
    if (!reach) return null;
    const w = ENGINE.getWeapon(active);
    const range = w?.range || 1;
    let best = null;
    for (const k of Object.keys(reach)) {
      const [xs, ys] = k.split(',');
      const ax = parseInt(xs, 10);
      const ay = parseInt(ys, 10);
      const cost = reach[k];
      if (cost === undefined) continue;
      if (ENGINE.distChebyshev(ax, ay, targetUnit.x, targetUnit.y) <= range && ENGINE.hasLineOfSight(st.floor, ax, ay, targetUnit.x, targetUnit.y)) {
        if (!best || cost < best.cost) {
          best = { x: ax, y: ay, cost };
        }
      }
    }
    if (!best) return null;
    const path = ENGINE.reconstructPath(fresh.parent, active.x, active.y, best.x, best.y);
    return { path, cost: best.cost };
  }

  async function handleClickTile(tile) {
    if (isBusy) return;
    const st = STATE.getState();
    const active = STATE.getActiveUnit();
    if (!active || active.team !== 'player' || !ENGINE.isAlive(active)) return;

    const key = `${tile.x},${tile.y}`;
    const targetUnit = ENGINE.unitAt(st, tile.x, tile.y);

    if (isOnline() && !isMyTurn(active)) {
      if (targetUnit) { inspectedUnitUid = targetUnit.uid; renderDrawer(); }
      else showDiceToast('🌐', `Waiting…`, `It is ${active.name}’s turn.`, 'normal', 1000);
      return;
    }

    if (selectedMode === 'spell' && selectedAbilityId) {
      let spTarget = targetUnit;
      let spKey = key;
      const ab = ENGINE.resolveAbilityForHero(active, selectedAbilityId);
      if (!spTarget && tile.wx !== undefined && (!ab || ab.target !== 'tile') && renderer.findUnitAtWorld) {
        const hit = renderer.findUnitAtWorld(tile.wx, tile.wy, 24, (u) => u.uid !== active.uid && !!renderer.overlays.targetTiles[`${u.x},${u.y}`]);
        if (hit) { spTarget = hit; spKey = `${hit.x},${hit.y}`; }
      }
      if (!renderer.overlays.targetTiles[spKey]) { AUDIO.miss(); return; }
      await executeAbilityOnTarget(active, selectedAbilityId, spTarget, spTarget ? { x: spTarget.x, y: spTarget.y } : tile);
      return;
    }

    if (selectedMode === 'item' && selectedItemRef?.data) {
      let itTarget = targetUnit;
      let itKey = key;
      if (!itTarget && tile.wx !== undefined && renderer.findUnitAtWorld) {
        const hit = renderer.findUnitAtWorld(tile.wx, tile.wy, 24, (u) => u.uid !== active.uid && !!renderer.overlays.targetTiles[`${u.x},${u.y}`]);
        if (hit) { itTarget = hit; itKey = `${hit.x},${hit.y}`; }
      }
      if (!itTarget || !renderer.overlays.targetTiles[itKey]) return;
      executeThrowItem(active, selectedItemRef, itTarget);
      return;
    }

    if (selectedMode === 'attack') {
      let chosenTarget = targetUnit;
      // Direct token hit-test against rendered enemy circle so zoomed-out taps always land accurately
      if (!chosenTarget && tile.wx !== undefined && renderer.findUnitAtWorld) {
        chosenTarget = renderer.findUnitAtWorld(
          tile.wx,
          tile.wy,
          26,
          (u) => u.uid !== active.uid && !!renderer.overlays.targetTiles?.[`${u.x},${u.y}`]
        ) || renderer.findUnitAtWorld(
          tile.wx,
          tile.wy,
          24,
          (u) => u.uid !== active.uid && ENGINE.canAttackTarget(st, active, u)
        );
      }
      // Fallback: allow tapping right next to a highlighted enemy in Attack mode
      if (!chosenTarget && renderer.overlays.targetTiles) {
        let bestDist = Infinity;
        for (const tk of Object.keys(renderer.overlays.targetTiles)) {
          const [txs, tys] = tk.split(',');
          const tx = parseInt(txs, 10);
          const ty = parseInt(tys, 10);
          const cheb = ENGINE.distChebyshev(tile.x, tile.y, tx, ty);
          if (cheb <= 1) {
            const d = ENGINE.distEuclidean(tile.x, tile.y, tx, ty);
            if (d < bestDist) {
              const cand = ENGINE.unitAt(st, tx, ty);
              if (cand && cand.uid !== active.uid && ENGINE.canAttackTarget(st, active, cand)) {
                bestDist = d;
                chosenTarget = cand;
              }
            }
          }
        }
      }
      if (!chosenTarget || chosenTarget.uid === active.uid) {
        showDiceToast('⚔', 'Select an Enemy', 'Tap a highlighted monster or rival to fight.', 'normal', 1100);
        return;
      }
      if (!active.hasAction) {
        showDiceToast('ACT', 'No Action Left', 'You already used your Action this turn!', 'normal', 1300);
        return;
      }
      if (!ENGINE.canAttackTarget(st, active, chosenTarget)) {
        showDiceToast('🛡', 'Protected!', 'Players in a Safe Zone cannot engage in PvP.', 'fail', 1300);
        return;
      }
      const w = ENGINE.getWeapon(active);
      const dist = ENGINE.distChebyshev(active.x, active.y, chosenTarget.x, chosenTarget.y);
      if (dist <= (w.range || 1) && ENGINE.hasLineOfSight(st.floor, active.x, active.y, chosenTarget.x, chosenTarget.y)) {
        openBattleConfirmModal(active, chosenTarget);
        return;
      }
      const charge = findBestChargePath(st, active, chosenTarget);
      if (charge) {
        openBattleConfirmModal(active, chosenTarget, charge.path, charge.cost);
        return;
      }
      if (dist <= (w.range || 1)) showDiceToast('LoS', 'Blocked!', 'A pillar blocks line of sight to this target.', 'fail', 1300);
      else showDiceToast('RNG', 'Out of Reach!', !active.rolledMove ? 'Roll 2d6 Move first to close distance!' : `Too far away (have ${active.movementLeft} move left).`, 'normal', 1300);
      return;
    }

    // Smart default move mode
    if (selectedMode === 'move') {
      let moveTapUnit = targetUnit;
      // If a finger tapped directly on an enemy's rendered token/ring (even slightly off square center), select that enemy!
      if (!moveTapUnit && tile.wx !== undefined && renderer.findUnitAtWorld) {
        moveTapUnit = renderer.findUnitAtWorld(
          tile.wx,
          tile.wy,
          18,
          (u) => u.uid !== active.uid && ENGINE.canAttackTarget(st, active, u)
        );
      }
      if (moveTapUnit && moveTapUnit.uid !== active.uid) {
        const w = ENGINE.getWeapon(active);
        const canFight = active.hasAction && ENGINE.canAttackTarget(st, active, moveTapUnit);
        const dist = ENGINE.distChebyshev(active.x, active.y, moveTapUnit.x, moveTapUnit.y);
        const hasLoS = ENGINE.hasLineOfSight(st.floor, active.x, active.y, moveTapUnit.x, moveTapUnit.y);
        const inRange = dist <= (w.range || 1) && hasLoS;
        if (canFight && inRange) {
          openBattleConfirmModal(active, moveTapUnit);
          return;
        }
        if (canFight) {
          const charge = findBestChargePath(st, active, moveTapUnit);
          if (charge) {
            openBattleConfirmModal(active, moveTapUnit, charge.path, charge.cost);
            return;
          }
          if (!active.rolledMove) {
            showDiceToast('2d6', 'Roll First!', 'Roll 2d6 to see if you can reach this target!', 'normal', 1300);
          } else if (dist <= (w.range || 1) && !hasLoS) {
            showDiceToast('LoS', 'Blocked!', 'A pillar is blocking your shot — move aside!', 'fail', 1300);
          } else {
            showDiceToast('RNG', 'Out of Reach!', `Need more movement (${active.movementLeft} left) to reach ${moveTapUnit.name}.`, 'normal', 1300);
          }
        } else if (!active.hasAction && ENGINE.canAttackTarget(st, active, moveTapUnit)) {
          showDiceToast('ACT', 'No Action Left', 'You already used your Action this turn!', 'normal', 1300);
        }
        inspectedUnitUid = moveTapUnit.uid;
        renderDrawer();
        return;
      }

      // Clicking a shop or portal tile while inside that safe zone opens it!
      const sz = ENGINE.getSafeZoneAt(st.floor, tile.x, tile.y);
      if (sz && ENGINE.unitInSafeZone(st, active)) {
        if (sz.shop.x === tile.x && sz.shop.y === tile.y) {
          openCornerShopModal(active);
          return;
        }
        if (sz.portal && sz.portal.x === tile.x && sz.portal.y === tile.y) {
          openSafeZonePortalModal(active, sz);
          return;
        }
      }

      if (!active.rolledMove) {
        showDiceToast('2d6', 'Roll First!', 'Click "Roll 2d6 Move" (or press D) to move!', 'normal', 1200);
        return;
      }

      if (reachableCache.reachable[key] !== undefined) {
        const path = ENGINE.reconstructPath(reachableCache.parent, active.x, active.y, tile.x, tile.y);
        const cost = reachableCache.reachable[key];
        await animateMoveUnit(active, path, cost);
      }
    }
  }

  async function animateMoveUnit(unit, path, totalCost) {
    if (!path.length) return;
    isBusy = true;
    try {
      const st = STATE.getState();
      renderer.overlays.pathPreview = [];
      for (const step of path) {
        unit.x = step.x;
        unit.y = step.y;
        AUDIO.step();
        // Auto-scoop any loot drop on tile!
        const picked = ENGINE.collectLootAt(st, unit, unit.x, unit.y);
        if (picked) {
          AUDIO.loot();
          renderer.addBurst(unit.x, unit.y, '#facc15', 12);
          renderer.addFloat(unit.x, unit.y, `+${picked.gold}g${picked.names.length ? ` +${picked.names.length}📦` : ''}`, '#fde047', true);
        }
        await sleep(95);
      }
      unit.movementLeft = Math.max(0, unit.movementLeft - totalCost);
    } finally {
      isBusy = false;
      refreshAllUI();
    }
  }

  function triggerIceShards(hero, target, inDuel = false) {
    if (!target || target.hp <= 0 || !ENGINE.hasEquipFlag(hero, 'iceShards')) return;
    const st = STATE.getState();
    const fullShards = ENGINE.hasEquipFlag(hero, 'fullIceShards');
    const rolls = [DICE.rollDice('1d6').total, DICE.rollDice('1d6').total, DICE.rollDice('1d6').total];
    const shards = rolls.map((r) => (fullShards ? r : Math.max(1, Math.floor(r / 2))));
    const total = shards.reduce((a, b) => a + b, 0);
    const dealt = ENGINE.applyDamage(st, target, total, hero, { isMagic: true, noDouble: true });
    const msg = `❄ ${fullShards ? 'Winterstaff ' : 'Frostbite '}Ice Shards: d6=[${rolls.join(',')}] → [${shards.join(']+[')}] = ${dealt} dmg!`;
    STATE.addLog(msg, 'spell');
    if (inDuel && duel) {
      duelLog(msg, 'spell');
      if (dealt > 0) duelFlash('monster', 'flash-hit');
    } else if (renderer) {
      renderer.addFloat(target.x, target.y, dealt === 0 ? 'IMMUNE!' : `-${dealt} SHARDS`, '#7dd3fc', true);
    }
  }

  function triggerRogueWeaponProcs(hero, target, isBaseAttack, isBladedAttack, inDuel) {
    if (!hero || !target || target.hp <= 0 || hero.team !== 'player') return;
    if (isBladedAttack && ENGINE.hasEquipFlag(hero, 'bleedOn46')) {
      const br = DICE.rollDice('1d6').total;
      if (br >= 4) {
        ENGINE.addStatus(target, 'bleeding', 3, { dmgPerTurn: 3 });
        const msg = `⚔ Backstabber (d6=${br})! ${target.name} takes 3 Bleed dmg/t for 3 turns!`;
        if (inDuel) duelLog(msg, 'crit');
        else { renderer.addFloat(target.x, target.y, 'BLEED 3/t!', '#e11d48', true); STATE.addLog(msg, 'crit'); }
      }
    }
    if (isBaseAttack && ENGINE.hasEquipFlag(hero, 'silenceOn46')) {
      const sr = DICE.rollDice('1d6').total;
      if (sr >= 4) {
        ENGINE.addStatus(target, 'silenced', 1);
        const msg = `🤫 Silencer (d6=${sr})! ${target.name} is SILENCED and cannot use abilities next turn!`;
        if (inDuel) duelLog(msg, 'spell');
        else { renderer.addFloat(target.x, target.y, 'SILENCED!', '#a78bfa', true); STATE.addLog(msg, 'spell'); }
      }
    }
  }

  function executeWeaponAttack(attacker, target) {
    if (attacker.team === 'player' && target.uid !== attacker.uid && (target.team === 'enemy' || target.team === 'player') && !duel) {
      startMonsterDuel(attacker, target, { kind: 'weapon' });
      return;
    }
    const st = STATE.getState();
    attacker.hasAction = false;
    const w = ENGINE.getWeapon(attacker);
    if (w.range > 1) renderer.addBeam(attacker.x, attacker.y, target.x, target.y, '#fde68a');
    const res = ENGINE.resolveAttack(st, attacker, target);
    playAttackFeedback(res, target);

    if (attacker.team === 'player') {
      // The Reckoning / Divine Encouragement: restore Spirit on attacks
      const sprGain = ENGINE.getEquipBonus(attacker, 'restoreSpiritOnAttack') + ENGINE.getEquipBonus(attacker, 'restoreSpiritOnBaseAttack');
      if (sprGain > 0 && attacker.usesSpirit) {
        const gained = ENGINE.restoreSpirit(attacker, sprGain);
        if (gained > 0) {
          renderer.addFloat(attacker.x, attacker.y, `+${gained} SPR`, '#38bdf8', false);
          STATE.addLog(`✨ ${attacker.name} restores +${gained} Spirit!`, 'spell');
        }
      }
      // Divinity: base attacks restore 5 HP
      const healGain = ENGINE.getEquipBonus(attacker, 'healOnBaseAttack');
      if (healGain > 0) {
        const healed = ENGINE.applyHealing(attacker, healGain);
        if (healed > 0) {
          renderer.addFloat(attacker.x, attacker.y, `+${healed} HP`, '#4ade80', false);
          STATE.addLog(`✨ Divinity restores +${healed} HP to ${attacker.name}!`, 'heal');
        }
      }
      // Atonement: attacks drain 7 resource points
      const drainAmt = ENGINE.getEquipBonus(attacker, 'drainResourceOnAttack');
      if (drainAmt > 0 && target.team === 'player') {
        const dr = ENGINE.drainUnitResource(target, drainAmt);
        if (dr.drained > 0) STATE.addLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${target.name}!`, 'spell');
      }
    }
    if (attacker.team === 'player' && target.hp > 0) {
      // Swordbreaker Helm: on base attack, roll d6; 3-6 = headbutt +5 dmg!
      if (ENGINE.hasEquipFlag(attacker, 'headbuttOn36')) {
        const hb = DICE.rollDice('1d6').total;
        if (hb >= 3) {
          const hd = ENGINE.applyDamage(st, target, 5, attacker);
          renderer.addFloat(target.x, target.y, `HEADBUTT -${hd}!`, '#fde047', true);
          STATE.addLog(`👑 Swordbreaker Helm! Rolled d6=${hb} → Headbutt for ${hd} dmg!`, 'crit');
        }
      }
      if (target.hp > 0) triggerIceShards(attacker, target, false);
      if (target.hp > 0) triggerRogueWeaponProcs(attacker, target, true, true, false);
    }

    resetToMoveMode();
    refreshAllUI();
  }

  function executeThrowItem(hero, entry, target) {
    if (target.uid !== hero.uid && (target.team === 'enemy' || target.team === 'player') && !duel) {
      startMonsterDuel(hero, target, { kind: 'throw', entry });
      return;
    }
    const st = STATE.getState();
    if (entry.data.actionType === 'bonus') hero.hasBonusAction = false; else hero.hasAction = false;
    hero.inventory = hero.inventory.filter((it) => it.uid !== entry.uid);
    renderer.addBeam(hero.x, hero.y, target.x, target.y, '#fde047');
    const roll = DICE.rollDice(entry.data.dice);
    const dealt = ENGINE.applyDamage(st, target, roll.total, hero);
    AUDIO.hit();
    renderer.addBurst(target.x, target.y, '#fde047', 12);
    renderer.addFloat(target.x, target.y, `-${dealt}`, '#fde047', true);
    showDiceToast(roll.total, entry.data.name, roll.text, 'normal');
    resetToMoveMode();
    refreshAllUI();
  }

  async function executeAbilityOnTarget(hero, abId, targetUnit, tile) {
    const ab = ENGINE.resolveAbilityForHero(hero, abId);
    if (!ab) return;
    if (!duel && targetUnit && targetUnit.uid !== hero.uid && (targetUnit.team === 'enemy' || targetUnit.team === 'player') && ['attack', 'spell_attack', 'auto_hit', 'save_single', 'flat_dice_attack', 'flat_fixed_attack', 'bleed_chain', 'necro_shadowbolt', 'wizard_bolt', 'shadow_bolt', 'mindscorch', 'burn_attack', 'freeze_attack', 'blind_attack', 'spirit_smite', 'spirit_exorcise', 'quick_jab_attack', 'cripple_debuff', 'flurry_3d6', 'malice_attack', 'discourage_debuff', 'hunter_fire_bow', 'hunter_focused_shot', 'hunter_tracking_shot', 'battle_rage_attack'].includes(ab.kind)) {
      const fromScroll = selectedItemRef && selectedItemRef.freeScroll;
      const scrollUid = fromScroll ? selectedItemRef.uid : null;
      startMonsterDuel(hero, targetUnit, { kind: 'ability', abId, fromScroll, scrollUid });
      return;
    }
    const st = STATE.getState();

    const fromScroll = selectedItemRef && selectedItemRef.freeScroll;
    if (fromScroll && selectedItemRef.uid) hero.inventory = hero.inventory.filter((i) => i.uid !== selectedItemRef.uid);

    const corCost = ENGINE.getAbilityCost(hero, ab.corruptionCost || 0);
    if (corCost > 0) {
      if (!ENGINE.hasCorruption(hero, corCost)) {
        AUDIO.miss();
        showDiceToast('COR', 'Not Enough Corruption!', `Need ${corCost} COR (have ${hero.corruption || 0}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendCorruption(hero, corCost);
    }
    const focCost = ab.focusCostAllMax ? (ENGINE.hasEquipFlag(hero, 'wolfUsesAvailableFocus') ? Math.max(1, hero.focus || 0) : (hero.maxFocus || 10)) : ENGINE.getAbilityCost(hero, ab.focusCost || 0);
    if (focCost > 0) {
      if (!ENGINE.hasFocus(hero, focCost)) {
        AUDIO.miss();
        showDiceToast('FOC', 'Not Enough Focus!', `Need ${focCost} FOC (have ${hero.focus || 0}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendFocus(hero, focCost);
    }
    const dexCost = ENGINE.getAbilityCost(hero, ab.dexCost || 0);
    if (dexCost > 0) {
      if (!ENGINE.hasDex(hero, dexCost)) {
        AUDIO.miss();
        showDiceToast('DEX', 'Not Enough Dexterity!', `Need ${dexCost} DEX (have ${hero.dex || 0}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendDex(hero, dexCost);
    }
    const manaCost = ab.manaCostHalfMax ? Math.ceil((hero.maxMana || 10) / 2) : ENGINE.getAbilityCost(hero, ab.manaCost || 0);
    if (manaCost > 0) {
      if (!ENGINE.hasMana(hero, manaCost)) {
        AUDIO.miss();
        showDiceToast('MP', 'Not Enough Mana!', `Need ${manaCost} MP (have ${hero.mana || 0}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendMana(hero, manaCost);
    }
    const exRem = ENGINE.hasEquipFlag(hero, 'exorciseRemaining');
    const spiritBeforeSpend = hero.spirit || 0;
    const sprCost = ab.spiritCostAll ? (exRem ? Math.max(1, spiritBeforeSpend) : (hero.maxSpirit || 10)) : ENGINE.getAbilityCost(hero, ab.spiritCost || 0);
    if (sprCost > 0) {
      if (!ENGINE.hasSpirit(hero, sprCost)) {
        AUDIO.miss();
        showDiceToast('SPR', 'Not Enough Spirit!', `Need ${sprCost} SPR (have ${spiritBeforeSpend}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendSpirit(hero, sprCost);
    }
    const stmCost = ENGINE.getAbilityCost(hero, ab.staminaCost || 0);
    if (stmCost > 0) {
      if (!ENGINE.hasStamina(hero, stmCost)) {
        AUDIO.miss();
        showDiceToast('STM', 'Not Enough Stamina!', `Need ${stmCost} STM (have ${hero.stamina || 0}).`, 'fail', 1300);
        return;
      }
      ENGINE.spendStamina(hero, stmCost);
    }
    if (ab.actionType === 'action') hero.hasAction = false;
    else if (ab.actionType === 'bonus') hero.hasBonusAction = false;
    if (ab.slotLevel > 0 && !fromScroll) ENGINE.spendSpellSlot(hero, ab.slotLevel);
    if (ab.cooldown) hero.cooldowns[abId] = ab.cooldown + 1;

    const spellMod = DICE.abilityMod(hero.stats[RULES.CLASSES[hero.classId]?.spellAbility || 'INT']);
    const scaledDice = (hero.level >= 5 && ab.scaleAt5) ? ab.scaleAt5 : ab.dice;

    if (ab.kind === 'malice_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const rPct = ENGINE.hasEquipFlag(hero, 'maliceFullReflect') ? 1.0 : 0.5;
      const dealt = ENGINE.applyDamage(st, targetUnit, ab.flatDmg * sb.mult, hero, { isMagic: true });
      if (targetUnit.hp > 0) ENGINE.addStatus(targetUnit, 'malice', 1, { charges: 1, reflectPct: rPct });
      AUDIO.spell();
      renderer.addFloat(targetUnit.x, targetUnit.y, `-${dealt} 👁`, '#c084fc', true);
      STATE.addLog(`👁 ${hero.name} casts Malice (${corCost} COR) on ${targetUnit.name} (${dealt} dmg${sb.label ? `, ${sb.label}` : ''} + ${Math.round(rPct * 100)}% next attack reflected)!`, 'spell');
    } else if (ab.kind === 'discourage_debuff' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const enhD = ENGINE.hasEquipFlag(hero, 'enhancedDiscourage');
      const dPct = enhD ? 0.25 : 0.5;
      if (enhD) ENGINE.applyDamage(st, targetUnit, 3 * sb.mult, hero, { isMagic: true });
      if (targetUnit.hp > 0) ENGINE.addStatus(targetUnit, 'discouraged', 2, { pct: dPct });
      AUDIO.spell();
      renderer.addFloat(targetUnit.x, targetUnit.y, enhD ? 'FEARMONGER!' : 'DISCOURAGED!', '#94a3b8', true);
      STATE.addLog(`🕯 ${hero.name} discourages ${targetUnit.name} (${corCost} COR)! ${enhD ? '3 dmg & ' : ''}${Math.round(dPct * 100)}% dmg for 2 turns.`, 'spell');
    } else if (ab.kind === 'quick_jab_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const w = ENGINE.getWeapon(hero);
      const baseDmg = (w.flatDamage !== undefined ? ENGINE.getBaseWeaponDamage(hero, w) : DICE.rollDice(w.damage).total) * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, baseDmg, hero);
      const d6 = DICE.rollDice('1d6').total;
      hero.quickJabUsesThisTurn = (hero.quickJabUsesThisTurn || 0) + 1;
      hero.usedQuickJabThisTurn = hero.quickJabUsesThisTurn >= (ENGINE.hasEquipFlag(hero, 'quickJabTwicePerTurn') ? 2 : 1);
      if (d6 >= 4) hero.hasAction = true;
      AUDIO.hit();
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'DODGED!' : `-${dealt}`, '#4ade80', true);
      showDiceToast(d6, d6 >= 4 ? 'Quick Jab: FREE ATTACK!' : 'Quick Jab', `Rolled d6 = ${d6}${d6 >= 4 ? ' (4–6 → act again!)' : ''}`, d6 >= 4 ? 'crit' : 'normal');
      STATE.addLog(`⚡ ${hero.name} uses Quick Jab (${dexCost} DEX) for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''} (rolled d6=${d6}${d6 >= 4 ? ' — FREE ATTACK!' : ''})!`, d6 >= 4 ? 'crit' : 'attack');
      triggerRogueWeaponProcs(hero, targetUnit, false, true, false);
    } else if (ab.kind === 'cripple_debuff' && targetUnit) {
      const enhCrip = ENGINE.hasEquipFlag(hero, 'enhancedCripple');
      const cChg = enhCrip ? 3 : 2;
      const cPct = enhCrip ? 0.25 : 0.5;
      ENGINE.addStatus(targetUnit, 'crippled', cChg, { charges: cChg, pct: cPct });
      AUDIO.spell();
      renderer.addFloat(targetUnit.x, targetUnit.y, enhCrip ? 'CRIPPLED (25%)!' : 'CRIPPLED!', '#4ade80', true);
      STATE.addLog(`🩹 ${hero.name} cripples ${targetUnit.name} (${dexCost} DEX)! Next ${cChg} attacks deal ${enhCrip ? '25%' : '½'} dmg.`, 'spell');
    } else if (ab.kind === 'flurry_3d6' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const fullF = ENGINE.hasEquipFlag(hero, 'fullBladeFlurry');
      const r1 = DICE.rollDice('1d6').total;
      const r2 = DICE.rollDice('1d6').total;
      const r3 = DICE.rollDice('1d6').total;
      const d1 = fullF ? r1 : Math.max(1, Math.floor(r1 / 2));
      const d2 = fullF ? r2 : Math.max(1, Math.floor(r2 / 2));
      const d3 = fullF ? r3 : Math.max(1, Math.floor(r3 / 2));
      const total = (d1 + d2 + d3) * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, total, hero);
      AUDIO.crit();
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} FLURRY`, '#4ade80', true);
      showDiceToast(total, fullF ? 'Blade Flurry (3× FULL d6!)' : 'Blade Flurry (3× d6÷2)', `[${r1}→${d1}]+[${r2}→${d2}]+[${r3}→${d3}]${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${total} dmg!`, 'crit');
      STATE.addLog(`🌪 ${hero.name} unleashes Blade Flurry (${dexCost} DEX${fullF ? ', Cloak of Fury!' : ''}): [${r1}→${d1}]+[${r2}→${d2}]+[${r3}→${d3}]${sb.label ? ` (${sb.label})` : ''} = ${dealt} dmg!`, 'crit');
      triggerRogueWeaponProcs(hero, targetUnit, false, true, false);
    } else if (ab.kind === 'restore_magic_armor') {
      hero.maxMagicArmor = ENGINE.getWizardMaxMagicArmor(hero);
      hero.magicArmor = hero.maxMagicArmor;
      AUDIO.spell();
      renderer.addFloat(hero.x, hero.y, `MAGIC ARMOR ${hero.magicArmor}`, '#38bdf8', true);
      STATE.addLog(`🛡 ${hero.name} restores Magic Armor to ${hero.magicArmor}/${hero.maxMagicArmor} (${manaCost} MP)!`, 'spell');
    } else if (ab.kind === 'rogue_dodge_buff') {
      ENGINE.addStatus(hero, 'rogue_dodge', 2, { charges: 2 });
      AUDIO.spell();
      renderer.addFloat(hero.x, hero.y, 'DODGE 70% (2×)', '#4ade80', true);
      STATE.addLog(`💨 ${hero.name} readies Dodge (${dexCost} DEX) — 70% chance to dodge next 2 attacks!`, 'spell');
    } else if (ab.kind === 'portal_escape') {
      openPortalModal(hero, false, 0); // mana already spent above
      return;
    } else if (ab.kind === 'bleed_chain' && targetUnit) {
      const dealt = ENGINE.applyDamage(st, targetUnit, 1, hero, { isMagic: true });
      let r = null;
      let stacked = false;
      if (targetUnit.hp > 0) {
        r = DICE.rollDice('1d6').total;
        if (r >= 5) {
          targetUnit.bleedStacks = targetUnit.bleedStacks || [];
          targetUnit.bleedStacks.push({ dmg: 1, turns: 2 });
          stacked = true;
        }
      }
      const stackCount = (targetUnit.bleedStacks || []).length;
      const corGain = ENGINE.getEquipBonus(hero, 'bleedRestoresCor');
      if (corGain > 0 && hero.usesCorruption) {
        hero.corruption = Math.min(hero.maxCorruption, (hero.corruption || 0) + corGain);
        STATE.addLog(`😈 Demon's Curse restores +${corGain} Corruption to ${hero.name}!`, 'spell');
      }
      if (dealt > 0 && ENGINE.hasEquipFlag(hero, 'bleedHealsCaster')) {
        const healed = ENGINE.applyHealing(hero, dealt);
        if (healed > 0) STATE.addLog(`💜 Soulsteal heals ${hero.name} for +${healed} HP!`, 'heal');
      }
      AUDIO.spell();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#e11d48');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : (stacked ? `-${dealt} (+1 BLEED)` : `-${dealt} BLEED`), '#fb7185', true);
      showDiceToast(r ?? dealt, stacked ? 'Bleed! (+1 Stack)' : 'Bleed', r ? `1 dmg • d6=${r}${stacked ? ` → +1 bleed/t × 2t (${stackCount} stack${stackCount === 1 ? '' : 's'})` : ''}` : `${dealt} dmg`, stacked ? 'crit' : 'normal');
      STATE.addLog(`🩸 ${hero.name} casts Bleed for ${dealt} dmg${r ? ` (d6=${r}${stacked ? ` → +1 Bleed/t for 2t • ${stackCount} stack${stackCount === 1 ? '' : 's'}!` : ''})` : ''}!`, stacked ? 'crit' : 'spell');
    } else if (ab.kind === 'necro_shadowbolt' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const dealt = ENGINE.applyDamage(st, targetUnit, (ab.flatDmg || 10) * sb.mult, hero, { isMagic: true });
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#a855f7');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : `-${dealt} 🌑`, '#c084fc', true);
      STATE.addLog(`🌑 ${hero.name} casts Shadowbolt (${corCost} COR) on ${targetUnit.name} for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}!`, 'crit');
    } else if (ab.kind === 'wizard_bolt' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const boltDmg = ENGINE.getBaseWeaponDamage(hero) * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, boltDmg, hero, { isMagic: true });
      AUDIO.spell();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#60a5fa');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : `-${dealt}`, '#93c5fd', true);
      STATE.addLog(`✦ ${hero.name} casts Bolt on ${targetUnit.name} for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}!`, 'spell');
    } else if (ab.kind === 'shadow_bolt' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const sDmg = ENGINE.getBaseWeaponDamage(hero) * 2 * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, sDmg, hero, { isMagic: true });
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#a855f7');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : `-${dealt} 🌑`, '#c084fc', true);
      STATE.addLog(`🌑 ${hero.name} casts Shadow Bolt (${manaCost} MP) on ${targetUnit.name} for ${dealt} dmg (2× Bolt)${sb.label ? ` (${sb.label})` : ''}!`, 'crit');
    } else if (ab.kind === 'mindscorch' && targetUnit) {
      const dr = ENGINE.drainUnitResource(targetUnit, Infinity);
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#e879f9');
      renderer.addFloat(targetUnit.x, targetUnit.y, dr.drained > 0 ? `-${dr.drained} ${dr.label}` : 'MINDSCORCH!', '#e879f9', true);
      STATE.addLog(`🧠 ${hero.name} casts Mindscorch on ${targetUnit.name}${dr.drained > 0 ? ` — drained ALL ${dr.drained} ${dr.label}!` : ' (no resource bar to drain)!'}`, 'crit');
    } else if (ab.kind === 'flat_fixed_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const dealt = ENGINE.applyDamage(st, targetUnit, ab.flatDmg * sb.mult, hero, { isMagic: true });
      AUDIO.spell();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#60a5fa');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : `-${dealt}`, '#93c5fd', true);
      STATE.addLog(`✦ ${hero.name} casts ${ab.name} on ${targetUnit.name} for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}!`, 'spell');
    } else if (ab.kind === 'burn_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, targetUnit, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && targetUnit.hp > 0) ENGINE.addStatus(targetUnit, 'burning', ab.burnTurns, { dmgPerTurn: ab.burnDmg });
      AUDIO.spell();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, ab.color || '#f97316');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'IMMUNE!' : `-${dealt} 🔥`, '#fb923c', true);
      STATE.addLog(`🔥 ${hero.name} casts ${ab.name} on ${targetUnit.name} (${dealt} dmg${sb.label ? `, ${sb.label}` : ''} + ${ab.burnDmg}/t for ${ab.burnTurns}t)!`, 'spell');
    } else if (ab.kind === 'freeze_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, targetUnit, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && targetUnit.hp > 0) ENGINE.addStatus(targetUnit, 'frozen', ab.freezeTurns || 1);
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#c084fc');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} ❄`, '#38bdf8', true);
      STATE.addLog(`❄ ${hero.name} casts ${ab.name} on ${targetUnit.name} (${dealt} dmg${sb.label ? `, ${sb.label}` : ''} + FROZEN)!`, 'crit');
    } else if (ab.kind === 'blind_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, targetUnit, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && targetUnit.hp > 0) ENGINE.addStatus(targetUnit, 'blinded', ab.blindTurns || 1);
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#facc15');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} ⚡`, '#facc15', true);
      STATE.addLog(`⚡ ${hero.name} casts ${ab.name} on ${targetUnit.name} (${dealt} dmg${sb.label ? `, ${sb.label}` : ''} + BLINDED 1t, -50% acc)!`, 'crit');
    } else if (ab.kind === 'hunter_fire_bow' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const w = ENGINE.getWeapon(hero);
      const baseDmg = ENGINE.getBaseWeaponDamage(hero, w);
      const tigerBonus = ENGINE.getEquipBonus(hero, 'bonusBowAndFocusedDmg');
      const hadTrack = ENGINE.hasStatus(hero, 'tracking_shot');
      let shotDmg = baseDmg;
      if (hadTrack) {
        ENGINE.removeStatus(hero, 'tracking_shot');
        shotDmg = w.trueshotTrackingDmg ? w.trueshotTrackingDmg : baseDmg + Math.ceil(baseDmg / 2);
      }
      let marksTxt = '';
      if (w.d6PctBonusOnBase) {
        const mr = DICE.rollDice('1d6').total;
        shotDmg = Math.round(shotDmg * (1 + mr * 0.1));
        marksTxt = ` [Marksman d6=${mr} → +${mr * 10}%]`;
        showDiceToast(mr, "Marksman's Bow!", `d6=${mr} → +${mr * 10}% dmg!`, mr >= 4 ? 'crit' : 'normal');
      }
      const dealt = ENGINE.applyDamage(st, targetUnit, Math.round((shotDmg + tigerBonus) * sb.mult), hero);
      let burnTxt = '';
      if (dealt > 0 && w.burnPctOfBase && targetUnit.hp > 0) {
        const bAmt = Math.max(1, Math.ceil(baseDmg * w.burnPctOfBase));
        const bTurns = w.burnTurns || 3;
        ENGINE.addStatus(targetUnit, 'burning', bTurns, { dmgPerTurn: bAmt });
        burnTxt = ` + ${bAmt} Burn/t × ${bTurns}t`;
      }
      AUDIO[hadTrack ? 'crit' : 'hit']();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, hadTrack ? '#f59e0b' : '#fde68a');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt}`, hadTrack ? '#f59e0b' : '#fde68a', hadTrack);
      STATE.addLog(`🏹 ${hero.name} fires ${w.name}${hadTrack ? ' (TRACKING BONUS!)' : ''}${marksTxt} at ${targetUnit.name} for ${dealt} dmg${tigerBonus ? ` (+${tigerBonus} Tiger Paws)` : ''}${burnTxt}${sb.label ? ` (${sb.label})` : ''}!`, hadTrack ? 'crit' : 'attack');
    } else if (ab.kind === 'hunter_focused_shot' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const w = ENGINE.getWeapon(hero);
      const baseDmg = ENGINE.getBaseWeaponDamage(hero, w);
      const tigerBonus = ENGINE.getEquipBonus(hero, 'bonusBowAndFocusedDmg');
      const fullD6 = ENGINE.hasEquipFlag(hero, 'focusedShotFullD6');
      const r = DICE.rollDice('1d6').total;
      const bonus = fullD6 ? r : Math.floor(r / 2);
      const dealt = ENGINE.applyDamage(st, targetUnit, Math.round((baseDmg + bonus + tigerBonus) * sb.mult), hero);
      AUDIO.crit();
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#f59e0b');
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt}`, '#f59e0b', true);
      showDiceToast(r, 'Focused Shot!', `d6=${r} → +${bonus} dmg (${fullD6 ? "Cheetah's full d6!" : '½ rounded down'}) + ${baseDmg} bow${tigerBonus ? ` +${tigerBonus}` : ''}${sb.mult > 1 ? ` ×${sb.mult}` : ''}`, 'crit');
      STATE.addLog(`🎯 ${hero.name} fires Focused Shot (${focCost} FOC, d6=${r} → +${bonus}${fullD6 ? " Cheetah's Cloak" : ''}) on ${targetUnit.name} for ${dealt} dmg${tigerBonus ? ` (+${tigerBonus} Tiger Paws)` : ''}${sb.label ? ` (${sb.label})` : ''}!`, 'crit');
    } else if (ab.kind === 'hunter_tracking_shot') {
      const sb = ENGINE.getSetBonus(hero);
      ENGINE.addStatus(hero, 'tracking_shot', 5);
      const gloveDmg = ENGINE.getEquipBonus(hero, 'trackingShotDmg');
      if (gloveDmg > 0 && targetUnit && targetUnit.uid !== hero.uid) {
        const dealt = ENGINE.applyDamage(st, targetUnit, gloveDmg * sb.mult, hero);
        AUDIO.crit();
        renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, '#f59e0b');
        renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} TRACK`, '#f59e0b', true);
        STATE.addLog(`🐯 ${hero.name} uses Tracking Shot (${dealt} dmg)! Next Fire Bow deals bonus damage!`, 'crit');
      } else {
        AUDIO.spell();
        renderer.addFloat(hero.x, hero.y, 'TRACKING READY', '#f59e0b', true);
        STATE.addLog(`👁 ${hero.name} uses Tracking Shot! Next Fire Bow deals bonus damage!`, 'spell');
      }
    } else if (ab.kind === 'hunter_summon_wolf') {
      const tier = ENGINE.getHunterWolfTier(hero);
      const isBear = !!ab.isBear || ENGINE.hasEquipFlag(hero, 'summonBear');
      const mult = isBear ? 1.5 : 1;
      let count = 1;
      let wolfHp = Math.ceil(tier.hp * mult);
      let wolfDmg = Math.ceil(tier.dmg * mult);
      let rollTxt = '';
      if (ENGINE.hasEquipFlag(hero, 'doubleWolfOn56')) {
        const d6 = DICE.rollDice('1d6').total;
        rollTxt = ` (Beastmaster d6=${d6})`;
        if (d6 >= 5) { count = 2; wolfHp = 15; wolfDmg = 3; }
      }
      if (ENGINE.hasEquipFlag(hero, 'wolfUsesAvailableFocus')) {
        const pct = Math.min(1, focCost / Math.max(1, hero.maxFocus || 10));
        wolfHp = Math.max(1, Math.round(wolfHp * pct));
        rollTxt += ` (Wolf Paws: ${Math.round(pct * 100)}% Focus)`;
      }
      const cName = isBear ? 'Bear' : 'Wolf';
      const cIcon = isBear ? '🐻' : '🐺';
      hero.wolves = Array.from({ length: count }, () => ({ name: cName, icon: cIcon, hp: wolfHp, maxHp: wolfHp, dmg: wolfDmg, accuracy: 70 }));
      AUDIO.spell();
      renderer.addBurst(hero.x, hero.y, '#f59e0b', 18);
      renderer.addFloat(hero.x, hero.y, count === 2 ? `2 ${cName.toUpperCase()}S (${wolfHp} HP)!` : `${cName.toUpperCase()} (${wolfHp} HP)!`, '#fde68a', true);
      STATE.addLog(`${cIcon} ${hero.name} summons ${count === 2 ? `2 ${cName}s (${wolfHp} HP, ${wolfDmg} dmg/t, 70% acc each)` : `a ${cName} (${wolfHp} HP, ${wolfDmg} dmg/t, 70% acc)`}${rollTxt}!`, 'crit');
    } else if (ab.kind === 'spirit_smite' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const dmg = Math.ceil(spiritBeforeSpend / 3) * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, dmg, hero, { isMagic: true });
      const sprGain = ENGINE.getEquipBonus(hero, 'restoreSpiritOnAttack');
      if (sprGain > 0 && hero.usesSpirit) {
        const gained = ENGINE.restoreSpirit(hero, sprGain);
        if (gained > 0) {
          renderer.addFloat(hero.x, hero.y, `+${gained} SPR`, '#38bdf8', false);
          STATE.addLog(`⚖ The Reckoning restores +${gained} Spirit to ${hero.name}!`, 'spell');
        }
      }
      const hvActive = ENGINE.hasEquipFlag(hero, 'holyVengeance') && hero.hp < hero.maxHp / 2;
      if (hvActive) {
        if (dealt > 0) {
          const vHeal = ENGINE.applyHealing(hero, Math.max(1, Math.ceil(dealt * 0.15)));
          if (vHeal > 0) {
            renderer.addFloat(hero.x, hero.y, `+${vHeal} HP`, '#4ade80', false);
            STATE.addLog(`🔥 Holy Vengeance heals ${hero.name} for +${vHeal} HP (15% of ${dealt})!`, 'heal');
          }
        }
        delete hero.cooldowns[ab.id];
      }
      const drainAmt = ENGINE.getEquipBonus(hero, 'drainResourceOnAttack');
      if (drainAmt > 0 && targetUnit.team === 'player') {
        const dr = ENGINE.drainUnitResource(targetUnit, drainAmt);
        if (dr.drained > 0) STATE.addLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${targetUnit.name}!`, 'spell');
      }
      AUDIO.spell();
      renderer.addBurst(targetUnit.x, targetUnit.y, '#38bdf8', 16);
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} SMITE`, dealt === 0 ? '#fde68a' : '#38bdf8', true);
      showDiceToast(dealt, 'Smite!', `⅓ of ${spiritBeforeSpend} remaining Spirit${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${dmg} dmg`, 'crit');
      STATE.addLog(`⚡ ${hero.name} Smites ${targetUnit.name} (${sprCost} SPR) for ${dealt} dmg${hvActive ? ' [Holy Vengeance: NO CD!]' : ''}${sb.label ? ` (${sb.label})` : ''}!`, 'spell');
    } else if (ab.kind === 'spirit_restore') {
      const amt = Math.ceil(hero.maxHp / 2);
      const healed = ENGINE.applyHealing(hero, amt);
      const cleansed = ENGINE.hasEquipFlag(hero, 'restoreCleansesNegatives') ? ENGINE.cleanseNegativeStatuses(hero) : 0;
      const dpPct = ENGINE.getEquipBonus(hero, 'restoreDealsDmgPct');
      if (dpPct > 0 && healed > 0) {
        const opp = (targetUnit && targetUnit.uid !== hero.uid) ? targetUnit : STATE.getAllUnits().find((u) => ENGINE.canAttackTarget(st, hero, u) && ENGINE.distChebyshev(hero.x, hero.y, u.x, u.y) <= 1);
        if (opp) {
          const rDmg = Math.max(1, Math.ceil(healed * dpPct));
          const rDealt = ENGINE.applyDamage(st, opp, rDmg, hero, { isMagic: true });
          renderer.addFloat(opp.x, opp.y, `-${rDealt} HOLY`, '#facc15', true);
          STATE.addLog(`✨ Divine Protection reflects ${rDealt} holy dmg (25% of ${healed}) to ${opp.name}!`, 'spell');
        }
      }
      AUDIO.heal();
      renderer.addBurst(hero.x, hero.y, '#4ade80', 14);
      renderer.addFloat(hero.x, hero.y, `+${healed} HP`, '#4ade80', true);
      showDiceToast(`+${healed}`, 'Restore!', `Healed +${healed} HP${cleansed > 0 ? ` • Cleansed ${cleansed}` : ''}`, 'normal');
      STATE.addLog(`✚ ${hero.name} casts Restore (${sprCost} SPR, +${healed} HP${cleansed > 0 ? `, cleansed ${cleansed} effect${cleansed === 1 ? '' : 's'}` : ''})!`, 'heal');
    } else if (ab.kind === 'spirit_exorcise' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const rawEx = Math.min(sprCost, 30);
      const fullDmg = Math.round(rawEx * sb.mult);
      const d6 = DICE.rollDice('1d6').total;
      const isFull = d6 >= 5;
      const dmg = isFull ? fullDmg : Math.max(1, Math.ceil(fullDmg / 2));
      const dealt = ENGINE.applyDamage(st, targetUnit, dmg, hero, { isMagic: true });
      if (ENGINE.hasEquipFlag(hero, 'exorciseDrainsAllResource') && targetUnit.team === 'player') {
        const dr = ENGINE.drainUnitResource(targetUnit, Infinity);
        if (dr.drained > 0) STATE.addLog(`⚔ Holy Warrior drains ALL ${dr.drained} ${dr.label} from ${targetUnit.name}!`, 'crit');
      } else {
        const drainAmt = ENGINE.getEquipBonus(hero, 'drainResourceOnAttack');
        if (drainAmt > 0 && targetUnit.team === 'player') {
          const dr = ENGINE.drainUnitResource(targetUnit, drainAmt);
          if (dr.drained > 0) STATE.addLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${targetUnit.name}!`, 'spell');
        }
      }
      AUDIO[isFull ? 'crit' : 'spell']();
      renderer.triggerShake(isFull ? 7 : 4);
      renderer.addBurst(targetUnit.x, targetUnit.y, '#fde047', isFull ? 22 : 12);
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} EXORCISE`, '#fde047', isFull);
      showDiceToast(d6, isFull ? 'Exorcise: FULL!' : 'Exorcise: HALF', `d6=${d6} • ${isFull ? '5–6 full' : '1–4 half'} → ${dmg} dmg`, isFull ? 'crit' : 'normal');
      STATE.addLog(`☀ ${hero.name} unleashes Exorcise (${sprCost} SPR, d6=${d6} → ${isFull ? 'FULL' : 'HALF'} dmg) on ${targetUnit.name} for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}!`, isFull ? 'crit' : 'spell');
    } else if (ab.kind === 'flat_dice_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const spBonus = ab.manaCost ? ENGINE.getEquipBonus(hero, 'bonusSpellDmg') : 0;
      const r = DICE.rollDice(ab.dice, { bonus: spBonus });
      const dealt = ENGINE.applyDamage(st, targetUnit, r.total * sb.mult, hero, { isMagic: !!ab.manaCost });
      AUDIO.crit();
      renderer.addBurst(targetUnit.x, targetUnit.y, '#f97316', 14);
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt}`, dealt === 0 ? '#fde68a' : '#f97316', true);
      showDiceToast(r.total * sb.mult, ab.name, `${r.text}${sb.mult > 1 ? ` ×${sb.mult}` : ''}`, 'crit');
      STATE.addLog(`${hero.name} hits ${targetUnit.name} with ${ab.name} for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}!`, 'attack', r.text);
    } else if (ab.kind === 'battle_rage_attack' && targetUnit) {
      const sb = ENGINE.getSetBonus(hero);
      const dmg = (ab.flatDmg || 2) * sb.mult;
      const dealt = ENGINE.applyDamage(st, targetUnit, dmg, hero);
      ENGINE.addStatus(hero, 'battle_rage', 3, { charges: 3 });
      AUDIO.crit();
      renderer.addFloat(targetUnit.x, targetUnit.y, dealt === 0 ? 'BLOCKED!' : `-${dealt} RAGE`, '#f97316', true);
      STATE.addLog(`😡 ${hero.name} uses Battle Rage (${stmCost} STM) for ${dealt} dmg${sb.label ? ` (${sb.label})` : ''}! Next 3 attacks deal +1 dmg!`, 'crit');
    } else if (ab.kind === 'weapon_half_aoe') {
      const sb = ENGINE.getSetBonus(hero);
      const w = ENGINE.getWeapon(hero);
      const baseDmg = w.flatDamage !== undefined ? ENGINE.getBaseWeaponDamage(hero, w) : DICE.rollDice(w.damage).total;
      const cleaveDmg = Math.ceil(baseDmg / 2) * sb.mult;
      AUDIO.hit();
      renderer.addRing(hero.x, hero.y, 1, '#f97316');
      renderer.triggerShake(5);
      const targets = STATE.getAllUnits().filter((u) => ENGINE.canAttackTarget(st, hero, u) && ENGINE.distChebyshev(hero.x, hero.y, u.x, u.y) <= 1);
      for (const u of targets) {
        const dealt = ENGINE.applyDamage(st, u, cleaveDmg, hero);
        renderer.addFloat(u.x, u.y, dealt === 0 ? 'BLOCKED!' : `-${dealt}`, dealt === 0 ? '#fde68a' : '#f97316', true);
      }
      showDiceToast(cleaveDmg, `Cleave (${targets.length} hit)`, `½ of ${baseDmg} rounded up${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${cleaveDmg} dmg`, 'normal');
      STATE.addLog(`${hero.name} uses Cleave (${stmCost} STM) for ${cleaveDmg} dmg${sb.label ? ` (${sb.label})` : ''} to ${targets.length} creature(s)!`, 'attack');
    } else if (ab.kind === 'buff') {
      if (ab.effect === 'surge') {
        hero.hasAction = true;
        AUDIO.levelUp();
        renderer.addFloat(hero.x, hero.y, 'ACTION SURGE!', '#facc15', true);
      } else {
        const isVoidR = ab.status === 'reincarnate' && ENGINE.hasEquipFlag(hero, 'voidReincarnate');
        const dur = isVoidR ? 99 : ((ab.status === 'reincarnate' && ENGINE.hasEquipFlag(hero, 'enhancedReincarnate')) ? 5 : (ab.duration || 2));
        ENGINE.addStatus(hero, ab.status, dur, { ...(ab.bonusAC ? { bonusAC: ab.bonusAC } : {}), ...(ab.charges ? { charges: ab.charges } : {}), ...(isVoidR ? { voidReincarnate: true } : {}) });
        AUDIO.spell();
        if (ab.status === 'blocking') {
          hero.maxShieldArmor = hero.maxStamina || 10;
          hero.shieldArmor = hero.maxShieldArmor;
          renderer.addFloat(hero.x, hero.y, `SHIELD +${hero.shieldArmor}`, '#fbbf24', true);
          STATE.addLog(`🛡 ${hero.name} uses Shield Block (${stmCost} STM) — gains ${hero.shieldArmor} Shield Armor for ${dur} turns (or until broken)!`, 'spell');
        } else {
          renderer.addFloat(hero.x, hero.y, `${RULES.STATUS_INFO[ab.status]?.name || ab.status}!`, ab.color || '#60a5fa');
        }
      }
    } else if (ab.kind === 'heal') {
      const bonus = (ab.addLevel ? hero.level : 0) + (ab.addSpellMod ? Math.max(0, spellMod) : 0);
      const roll = DICE.rollDice(ab.healDice, { bonus });
      const healed = ENGINE.applyHealing(hero, roll.total);
      AUDIO.heal();
      renderer.addFloat(hero.x, hero.y, `+${healed} HP`, '#4ade80', true);
      showDiceToast(roll.total, ab.name, roll.text, 'normal');
    } else if (ab.kind === 'teleport') {
      renderer.addBurst(hero.x, hero.y, ab.color || '#93c5fd', 12);
      hero.x = tile.x; hero.y = tile.y;
      ENGINE.collectLootAt(st, hero, hero.x, hero.y);
      AUDIO.spell();
    } else if (ab.kind === 'auto_hit' && targetUnit) {
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, ab.color || '#a78bfa');
      const roll = DICE.rollDice(ab.dice);
      const dealt = ENGINE.applyDamage(st, targetUnit, roll.total, hero);
      AUDIO.spell();
      renderer.addBurst(targetUnit.x, targetUnit.y, ab.color || '#a78bfa', 16);
      renderer.addFloat(targetUnit.x, targetUnit.y, `-${dealt}`, ab.color || '#c084fc', true);
      showDiceToast(roll.total, ab.name, roll.text, 'normal');
    } else if (ab.kind === 'save_single' && targetUnit) {
      const save = ENGINE.resolveSavingThrow(targetUnit, ab.saveAbility, ENGINE.getSpellDC(hero));
      renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, ab.color || '#fde68a');
      if (save.success) {
        AUDIO.miss();
        renderer.addFloat(targetUnit.x, targetUnit.y, 'SAVED!', '#cbd5e1');
      } else {
        const roll = DICE.rollDice(scaledDice);
        const dealt = ENGINE.applyDamage(st, targetUnit, roll.total, hero);
        AUDIO.spell();
        renderer.addFloat(targetUnit.x, targetUnit.y, `-${dealt}`, ab.color || '#fde68a', true);
        showDiceToast(roll.total, ab.name, roll.text, 'normal');
      }
    } else if (ab.kind === 'aoe_save' || ab.kind === 'aoe_attack') {
      const center = ab.kind === 'aoe_attack' ? { x: hero.x, y: hero.y } : tile;
      const rad = ab.aoeRadius || 1;
      AUDIO.spell();
      renderer.addRing(center.x, center.y, rad, ab.color || '#ff6b2b');
      renderer.triggerShake(6);
      const dmgRoll = DICE.rollDice(ab.dice, { bonus: ab.ability ? DICE.abilityMod(hero.stats[ab.ability]) : 0 });
      const targets = STATE.getAllUnits().filter((u) => ENGINE.canAttackTarget(st, hero, u) && ENGINE.distChebyshev(center.x, center.y, u.x, u.y) <= rad);
      for (const u of targets) {
        if (ab.kind === 'aoe_attack') {
          const res = ENGINE.resolveAttack(st, hero, u, { label: ab.name, dice: ab.dice });
          if (res.hit) renderer.addFloat(u.x, u.y, `-${res.damage}`, '#fde047', res.crit);
        } else {
          const save = ENGINE.resolveSavingThrow(u, ab.saveAbility, ENGINE.getSpellDC(hero));
          const amt = save.success && ab.halfOnSave ? Math.floor(dmgRoll.total / 2) : (save.success ? 0 : dmgRoll.total);
          const dealt = ENGINE.applyDamage(st, u, amt, hero);
          if (!save.success && ab.inflictStatus && u.hp > 0) ENGINE.addStatus(u, ab.inflictStatus, ab.statusDuration || 2);
          renderer.addFloat(u.x, u.y, `-${dealt}`, ab.color || '#fb923c', !save.success);
        }
      }
      showDiceToast(dmgRoll.total, `${ab.name} (${targets.length} hit)`, dmgRoll.text, 'normal');
    } else if ((ab.kind === 'attack' || ab.kind === 'spell_attack') && targetUnit) {
      const hits = ab.hits || 1;
      const extra = ab.extraDiceByLevel ? ab.extraDiceByLevel[hero.level] : ab.extraDice;
      for (let i = 0; i < hits; i++) {
        if (!ENGINE.isAlive(targetUnit) || st.screen === 'victory') break;
        if (ab.kind === 'spell_attack' || ENGINE.distChebyshev(hero.x, hero.y, targetUnit.x, targetUnit.y) > 1) {
          renderer.addBeam(hero.x, hero.y, targetUnit.x, targetUnit.y, ab.color || '#f97316');
        }
        const res = ENGINE.resolveAttack(st, hero, targetUnit, {
          isSpell: ab.kind === 'spell_attack',
          label: ab.name,
          dice: ab.kind === 'spell_attack' ? scaledDice : undefined,
          extraDice: extra,
          atkBonus: ab.atkBonus || 0,
          inflictStatus: ab.inflictStatus,
          saveAbility: ab.saveAbility,
          statusDuration: ab.statusDuration,
        });
        playAttackFeedback(res, targetUnit);
        if (hits > 1) await sleep(220);
      }
    }

    if (targetUnit && targetUnit.hp > 0 && ['wizard_bolt', 'shadow_bolt', 'flat_fixed_attack', 'burn_attack', 'freeze_attack', 'blind_attack', 'flat_dice_attack'].includes(ab.kind)) {
      triggerIceShards(hero, targetUnit, false);
    }

    resetToMoveMode();
    refreshAllUI();
  }

  function playAttackFeedback(res, target) {
    if (res.blocked) {
      const aLeft = ENGINE.hasStatus(target, 'blocking') ? (target.shieldArmor || 0) : null;
      AUDIO.spell();
      renderer.addFloat(target.x, target.y, aLeft ? `🛡 BLOCKED! (${aLeft} left)` : '🛡 BLOCKED!', '#fde68a', true);
      showDiceToast('0', 'Shield Block!', aLeft !== null ? `Damage absorbed (${aLeft} armor left)!` : 'All damage absorbed!', 'crit');
    } else if (!res.hit) {
      AUDIO.miss();
      renderer.addFloat(target.x, target.y, 'MISS', '#cbd5e1');
      showDiceToast(res.roll.raw, `${res.label} — MISS`, res.detail, res.roll.isNat1 ? 'fail' : 'normal');
    } else if (res.crit) {
      AUDIO.crit();
      renderer.triggerShake(9);
      renderer.addBurst(target.x, target.y, '#fde047', 22);
      renderer.addFloat(target.x, target.y, `CRIT! -${res.damage}`, '#fde047', true);
      showDiceToast(res.roll.raw, `CRITICAL! -${res.damage}`, res.detail, 'crit');
    } else {
      AUDIO.hit();
      renderer.triggerShake(4);
      renderer.addBurst(target.x, target.y, '#f87171', 12);
      renderer.addFloat(target.x, target.y, `-${res.damage}`, '#fca5a5', true);
      showDiceToast(res.roll.raw, `HIT! -${res.damage}`, res.detail, 'normal');
    }
  }

  // ==================== TURN LOOP & RESPAWN ====================
  function handleEndTurn() {
    if (isBusy) return;
    clearTimeout(diceTimer);
    $('dice-toast')?.classList.add('hidden');
    if (renderer && renderer.resetInput) renderer.resetInput();
    const st = STATE.getState();
    if (st.screen === 'victory') { showVictoryScreen(); return; }
    const curActive = STATE.getActiveUnit();
    if (isOnline() && curActive && curActive.team === 'player' && !isMyTurn(curActive)) {
      showDiceToast('🌐', 'Not Your Turn', `Waiting for ${curActive.name}.`, 'normal', 1000);
      return;
    }
    const res = ENGINE.advanceTurn(st);
    if (!res?.unit) return;
    const next = res.unit;

    // Move monsters only once at the end of all players' turns (when the round wraps)
    const ambush = res.roundEnded ? ENGINE.moveMonstersRandomly(st, 2) : null;
    res.events?.forEach((ev) => renderer.addFloat(ev.unit.x, ev.unit.y, ev.text, ev.color));
    resetToMoveMode();
    inspectedUnitUid = next.team === 'player' ? next.uid : inspectedUnitUid;
    refreshAllUI();
    if (isOnline()) broadcastOnlineNow();

    if (ambush) {
      AUDIO.turn();
      STATE.addLog(`⚠ ${ambush.monster.name} moved next to ${ambush.hero.name} and started a battle!`, 'crit');
      renderer.centerOnTile(ambush.hero.x, ambush.hero.y);
      startMonsterDuel(ambush.hero, ambush.monster, null, true);
      return;
    }

    if (next.team === 'enemy') {
      runEnemyTurnSequence(next);
    } else {
      AUDIO.turn();
      renderer.centerOnTile(next.x, next.y);
      if (next.needsRespawn) openRespawnModal(next);
      else showPassBanner(next);
    }
  }

  async function runEnemyTurnSequence(enemy) {
    isBusy = true;
    try {
      const st = STATE.getState();
      const plan = AI.chooseEnemyActions(st, enemy);
      if (plan.movePath?.length) {
        for (const step of plan.movePath) {
          enemy.x = step.x; enemy.y = step.y;
          await sleep(75);
        }
      }
      if (plan.action) {
        const result = AI.executeEnemyAction(st, enemy, plan.action);
        if (result) {
          if (result.kind === 'aoe') {
            AUDIO.spell();
            renderer.addRing(result.center.x, result.center.y, result.radius, result.color);
            renderer.triggerShake(7);
            result.results.forEach((r) => renderer.addFloat(r.target.x, r.target.y, `-${r.damage}`, result.color, !r.saved));
          } else if (result.kind === 'attack') {
            if (result.isRanged) renderer.addBeam(enemy.x, enemy.y, result.target.x, result.target.y, enemy.isBoss ? '#ef4444' : '#c084fc');
            playAttackFeedback(result.res, result.target);
          }
          await sleep(enemy.isBoss ? 520 : 280);
        }
      }
    } finally {
      isBusy = false;
    }
    handleEndTurn();
  }

  function openRespawnModal(hero) {
    const st = STATE.getState();
    openModal(`
      <h3>💀 ${escapeHtml(hero.name)} Was Slain!</h3>
      <p style="color:var(--text-muted);">Choose any of the <strong>four corner Safe Zones</strong> to respawn at full HP &amp; spell slots:</p>
      <div class="corner-grid">
        ${st.floor.safeZones.map((z) => `
          <div class="corner-card" data-corner="${z.id}" style="border-color:${z.color};">
            <div style="font-size:24px; margin-bottom:4px;">🛡</div>
            <div style="font-weight:700; color:${z.color};">${z.name}</div>
            <div style="font-size:11px; color:var(--text-muted);">3×3 Safe Zone &amp; Shop</div>
          </div>`).join('')}
      </div>
    `, true);
    $('modal-card').querySelectorAll('[data-corner]').forEach((card) => card.addEventListener('click', () => {
      const z = ENGINE.respawnPlayerAtCorner(st, hero, card.dataset.corner);
      AUDIO.heal();
      closeModal();
      renderer.centerOnTile(hero.x, hero.y);
      renderer.addBurst(hero.x, hero.y, z.color, 18);
      refreshAllUI();
      showPassBanner(hero);
    }));
  }

  // ==================== CORNER SHOP MODAL ====================
  function openCornerShopModal(hero) {
    const st = STATE.getState();
    const sz = ENGINE.getSafeZoneAt(st.floor, hero.x, hero.y);
    const zoneId = sz ? sz.id : 'nw';
    const uniquePotionId = RULES.CLASS_POTIONS[hero.classId] || 'stamina_potion';
    const alwaysPotions = ['healing_potion', uniquePotionId, 'teleport_potion'];
    const render = () => {
      const randomItems = ENGINE.getZoneShopStockForHero(st, zoneId, hero);
      openModal(`
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <h3>🛒 ${sz ? sz.name : 'Corner'} Shop</h3>
          <strong style="color:#fde68a; font-size:15px;">${escapeHtml(hero.name)}: ${hero.gold}g</strong>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin:8px 0 12px; padding:8px; border-radius:8px; background:rgba(74,222,128,0.08); border:1px solid rgba(74,222,128,0.3);">
          <span style="font-size:12px;">🛏 Rest at Inn — Restore to Full HP (${hero.hp}/${hero.maxHp}) &amp; All Resources</span>
          <button class="btn btn-sm btn-success" id="shop-heal" ${hero.gold < 25 ? 'disabled' : ''}>Rest at Inn (25g)</button>
        </div>

        <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:6px;">Potions (3 per player • Refills 3 turns after selling out)</div>
        <div class="popover-grid" style="margin-bottom:12px;">
          ${alwaysPotions.map((pid) => {
            const d = RULES.ITEMS[pid];
            if (!d) return '';
            const pSt = ENGINE.getHeroShopPotionState(hero, pid);
            const soldOut = pSt.remaining <= 0;
            return `<div class="spell-card" style="border-color:${soldOut ? 'rgba(248,113,113,0.4)' : 'rgba(250,204,21,0.35)'};">
              <div class="sc-top"><span style="color:${rarityColor(d)};">${d.icon} ${d.name}</span><span class="sc-tag" style="color:#fde68a;">${d.value}g</span></div>
              <div class="sc-desc" style="margin-bottom:5px;">${d.desc}</div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                <span style="font-size:10.5px; color:${soldOut ? '#f87171' : '#86efac'};">${soldOut ? `Restocks in ${pSt.restockIn} turn${pSt.restockIn === 1 ? '' : 's'}` : `${pSt.remaining}/3 left`}</span>
                <button class="btn btn-sm btn-primary" data-buy-pot="${d.id}" ${soldOut || hero.gold < d.value ? 'disabled' : ''}>${soldOut ? 'Empty' : 'Buy'}</button>
              </div>
            </div>`;
          }).join('')}
        </div>

        <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:6px;">Random Gear &amp; Supplies (Green Tier+)</div>
        <div class="popover-grid" style="grid-template-columns:repeat(3, minmax(0, 1fr));">
          ${randomItems.map((id) => {
            const d = RULES.ITEMS[id];
            if (!d) return '';
            const buyPrice = d.id === 'teleport_potion' ? 100 : (d.rarity === 'epic' || d.rarity === 'legendary') ? 500 : d.rarity === 'rare' ? 300 : d.rarity === 'uncommon' ? 150 : d.value;
            return `<div class="spell-card" style="padding:6px 8px;">
              <div class="sc-top"><span style="color:${rarityColor(d)};">${d.icon} ${d.name}</span><span class="sc-tag" style="color:#fde68a;">${buyPrice}g</span></div>
              <div class="sc-desc" style="margin-bottom:4px;">${d.desc}</div>
              <button class="btn btn-sm btn-primary" data-buy="${d.id}" ${hero.gold < buyPrice ? 'disabled' : ''}>Buy</button>
            </div>`;
          }).join('')}
        </div>

        <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin:10px 0 5px;">Sell Your Loot (60% Value)</div>
        <div class="popover-grid" style="grid-template-columns:repeat(3, minmax(0, 1fr));">
          ${hero.inventory.length === 0 ? `<div style="color:var(--text-muted); font-size:12px;">No unequipped items to sell.</div>` : hero.inventory.map((it) => {
            const d = RULES.ITEMS[it.id];
            const val = Math.max(1, Math.floor((d.value || 0) * 0.6));
            return `<div class="spell-card" style="padding:6px 8px;">
              <div class="sc-top"><span style="color:${rarityColor(d)};">${d.icon} ${d.name}</span><span class="sc-tag" style="color:#86efac;">${val}g</span></div>
              <button class="btn btn-sm" data-sell="${it.uid}" style="margin-top:4px;">Sell ${val}g</button>
            </div>`;
          }).join('')}
        </div>

        <div class="modal-actions"><button class="btn btn-primary" id="shop-close">Done</button></div>
      `);
      $('shop-close').addEventListener('click', () => { closeModal(); refreshAllUI(); });
      $('shop-heal').addEventListener('click', () => {
        if (hero.gold < 25) return;
        hero.gold -= 25;
        hero.hp = hero.maxHp;
        if (hero.usesStamina) hero.stamina = hero.maxStamina;
        if (hero.usesSpirit) hero.spirit = hero.maxSpirit;
        if (hero.usesMana) hero.mana = hero.maxMana;
        if (hero.usesDex) hero.dex = hero.maxDex;
        if (hero.usesCorruption) hero.corruption = hero.maxCorruption;
        if (hero.usesFocus) hero.focus = hero.maxFocus;
        hero.spellSlots = STATE.deepClone(hero.maxSpellSlots);
        hero.statuses = [];
        AUDIO.heal();
        render();
      });
      $('modal-card').querySelectorAll('[data-buy-pot]').forEach((b) => b.addEventListener('click', () => {
        const pid = b.dataset.buyPot;
        const d = RULES.ITEMS[pid];
        const pSt = ENGINE.getHeroShopPotionState(hero, pid);
        if (!d || pSt.remaining <= 0 || hero.gold < d.value) return;
        hero.gold -= d.value;
        pSt.remaining -= 1;
        if (pSt.remaining === 0) pSt.restockIn = 3;
        hero.inventory.push({ uid: STATE.uid('itm'), id: d.id });
        AUDIO.loot();
        STATE.addLog(`${hero.name} buys ${d.name} for ${d.value}g (${pSt.remaining > 0 ? `${pSt.remaining}/3 left` : 'sold out — restocks after 3 turns'}).`, 'loot');
        render();
      }));
      $('modal-card').querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => {
        const d = RULES.ITEMS[b.dataset.buy];
        const buyPrice = d?.id === 'teleport_potion' ? 100 : d && (d.rarity === 'epic' || d.rarity === 'legendary') ? 500 : d?.rarity === 'rare' ? 300 : d?.rarity === 'uncommon' ? 150 : (d?.value || 0);
        if (!d || hero.gold < buyPrice) return;
        hero.gold -= buyPrice;
        hero.inventory.push({ uid: STATE.uid('itm'), id: d.id });
        AUDIO.loot();
        STATE.addLog(`${hero.name} buys ${d.name} for ${buyPrice}g.`, 'loot');
        render();
      }));
      $('modal-card').querySelectorAll('[data-sell]').forEach((b) => b.addEventListener('click', () => {
        const idx = hero.inventory.findIndex((i) => i.uid === b.dataset.sell);
        if (idx < 0) return;
        const d = RULES.ITEMS[hero.inventory[idx].id];
        const val = Math.max(1, Math.floor((d.value || 0) * 0.6));
        hero.gold += val;
        hero.inventory.splice(idx, 1);
        AUDIO.loot();
        STATE.addLog(`${hero.name} sells ${d.name} for ${val}g.`, 'loot');
        render();
      }));
    };
    render();
  }

  // ==================== SAFE-ZONE PORTALS / SAVE / HELP / VICTORY ====================
  function openSafeZonePortalModal(hero, currentZone) {
    const st = STATE.getState();
    const others = (st.floor.safeZones || []).filter((z) => !currentZone || z.id !== currentZone.id);
    openModal(`
      <h3 style="color:#c4b5fd;">🌀 Safe-Zone Portal</h3>
      <p style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">
        Choose any other Safe Zone to teleport <strong>${escapeHtml(hero.name)}</strong> immediately:
      </p>
      <div class="corner-grid">
        ${others.map((z) => `
          <button class="corner-card" data-szp="${z.id}" style="border-color:${z.color};">
            <div style="font-weight:700; color:${z.color};">🌀 ${z.name}</div>
            <div style="font-size:11px; color:var(--text-muted);">3×3 Safe Zone &amp; Shop</div>
          </button>`).join('')}
      </div>
      <div class="modal-actions"><button class="btn" id="szp-cancel">Cancel</button></div>
    `);
    $('szp-cancel').addEventListener('click', () => closeModal());
    $('modal-card').querySelectorAll('[data-szp]').forEach((b) => b.addEventListener('click', () => {
      const z = st.floor.safeZones.find((sz) => sz.id === b.dataset.szp);
      if (!z) return;
      let spot = { x: z.spawn.x, y: z.spawn.y };
      if (ENGINE.unitAt(st, spot.x, spot.y, hero.uid)) {
        for (let ty = z.y1; ty <= z.y2; ty++) {
          for (let tx = z.x1; tx <= z.x2; tx++) {
            if ((tx === z.shop.x && ty === z.shop.y) || (z.portal && tx === z.portal.x && ty === z.portal.y)) continue;
            if (!ENGINE.unitAt(st, tx, ty, hero.uid)) { spot = { x: tx, y: ty }; break; }
          }
        }
      }
      hero.x = spot.x;
      hero.y = spot.y;
      AUDIO.spell();
      STATE.addLog(`🌀 ${hero.name} teleports through the Safe-Zone Portal to ${z.name}!`, 'spell');
      closeModal();
      renderer.centerOnTile(hero.x, hero.y);
      renderer.addBurst(hero.x, hero.y, '#c084fc', 18);
      refreshAllUI();
    }));
  }

  function openSaveModal(mode = 'both') {
    const sums = STATE.getSaveSummaries();
    openModal(`
      <h3>💾 Save &amp; Load</h3>
      ${sums.map((s) => `<div class="item-row" style="padding:10px;">
        <div class="ir-info"><div class="ir-name">Slot ${s.slot} ${s.empty ? '(Empty)' : `— Round ${s.round}`}</div><div class="ir-desc">${s.empty ? 'No save' : escapeHtml(s.partyNames)}</div></div>
        <div style="display:flex; gap:5px;">
          ${mode !== 'load' ? `<button class="btn btn-sm btn-primary" data-sv="${s.slot}">Save</button>` : ''}
          ${!s.empty ? `<button class="btn btn-sm" data-ld="${s.slot}">Load</button>` : ''}
          ${!s.empty ? `<button class="btn btn-sm btn-danger" data-dl="${s.slot}">✕</button>` : ''}
        </div>
      </div>`).join('')}
      <div class="modal-actions" style="justify-content:space-between;">
        <button class="btn btn-sm" id="md-exp">⇩ Export JSON</button>
        <button class="btn" id="md-cls">Close</button>
      </div>
    `);
    $('md-cls').addEventListener('click', closeModal);
    $('md-exp').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([STATE.exportSaveJSON()], { type: 'application/json' }));
      a.download = `emberfall-ffa-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    });
    $('modal-card').querySelectorAll('[data-sv]').forEach((b) => b.addEventListener('click', () => { STATE.saveToSlot(Number(b.dataset.sv)); openSaveModal(mode); }));
    $('modal-card').querySelectorAll('[data-ld]').forEach((b) => b.addEventListener('click', () => {
      if (STATE.loadFromSlot(Number(b.dataset.ld))) {
        duel = null;
        $('duel-overlay')?.classList.add('hidden');
        closeModal();
        resetToMoveMode();
        showScreen('play');
        refreshAllUI();
      }
    }));
    $('modal-card').querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => { STATE.deleteSlot(Number(b.dataset.dl)); openSaveModal(mode); }));
  }

  function openHelpModal() {
    openModal(`
      <h3>? Free-for-All Rules</h3>
      <div style="font-size:12.5px; color:var(--text-muted); line-height:1.58;">
        <p><strong style="color:var(--gold-bright);">Goal:</strong> Everyone plays for themselves! Attack <strong>Malakor the Evil Wizard</strong> in the center whenever you want — the player who lands the killing blow <strong>WINS</strong>!</p>
        <p style="margin-top:6px;"><strong style="color:var(--gold-bright);">Movement (2d6):</strong> Click <strong>Roll 2d6 Move</strong> (or press <code>D</code>) each turn to roll two six-sided dice for your movement distance.</p>
        <p style="margin-top:6px;"><strong style="color:var(--gold-bright);">Monster Tiers &amp; Drops:</strong> <span style="color:#4ade80;">Green</span> (lowest), <span style="color:#60a5fa;">Blue</span> (mid), <span style="color:#c084fc;">Purple</span> (highest). Tougher monsters drop much more gold &amp; rarer gear! Melee kills auto-loot; ranged kills leave a glowing pickup on the map.</p>
        <p style="margin-top:6px;"><strong style="color:var(--gold-bright);">PvP Combat:</strong> Outside the <strong>four 3×3 Corner Safe Zones</strong>, you can attack rivals directly—the defeated player drops <strong>half their gold</strong> and <strong>1 random item</strong> to the victor!</p>
        <p style="margin-top:6px;"><strong style="color:var(--gold-bright);">Safe Zones, Respawn &amp; Shops:</strong> Inside any 3×3 corner you cannot be attacked or stolen from. Click <strong>Shop</strong> to buy gear/full heal (25g) or sell loot (60%). If you die, you drop 25% of your gold and choose any corner to respawn!</p>
      </div>
      <div class="modal-actions"><button class="btn btn-primary" id="md-hok">Let’s Go!</button></div>
    `);
    $('md-hok').addEventListener('click', closeModal);
  }

    // ==================== ONLINE WEBRTC ROOM LOBBY (PEERJS) ====================
    function renderOnlineLobbyList(code, players) {
      const box = $('online-lobby-list');
      if (!box) return;
      const info = PEER.getInfo();
      const rows = (players || []).map((p) => {
        const cls = RULES.CLASSES[p.classId] || RULES.CLASSES.fighter;
        const race = RULES.RACES[p.race] || RULES.RACES.human;
        return `<div class="leaderboard-row" style="padding:7px 10px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="width:28px; height:28px; border-radius:50%; background:${p.color}33; border:2px solid ${p.color}; display:inline-flex; align-items:center; justify-content:center;">${cls.icon}</span>
            <div>
              <strong style="color:var(--gold-bright);">${escapeHtml(p.name)}</strong> ${p.isHost ? '<span class="badge" style="color:#fde68a;">HOST</span>' : ''}
              <div style="font-size:11px; color:var(--text-muted);">${race.name} ${cls.name}</div>
            </div>
          </div>
          <span style="color:#4ade80; font-size:11px; font-weight:700;">● Ready</span>
        </div>`;
      }).join('');
      const sig = info.signalStatus || 'online';
      const sigTxt = sig === 'online' ? '🟢 Room Live' : sig === 'reconnecting' ? '🟡 Reconnecting…' : '🔴 Offline';
      const sigCol = sig === 'online' ? '#4ade80' : sig === 'reconnecting' ? '#facc15' : '#f87171';
      box.innerHTML = `
        <div style="text-align:center; margin-bottom:10px;">
          <div style="font-size:11px; text-transform:uppercase; color:var(--text-muted); letter-spacing:0.12em;">Room Code</div>
          <div style="font-family:Consolas, monospace; font-size:32px; font-weight:800; letter-spacing:0.25em; color:#93c5fd;">${escapeHtml(code)}</div>
          <div style="margin:4px 0 6px;"><span id="ol-signal-status" class="badge" style="color:${sigCol}; border:1px solid ${sigCol}66; font-size:11px;">${sigTxt}</span></div>
          <div style="font-size:11px; color:var(--text-muted); margin-bottom:6px;">${info.isHost ? 'Keep this tab open on-screen while players join.' : 'Connected to room lobby.'}</div>
          <button class="btn btn-sm" id="ol-copy-link">📋 Copy Invite Link</button>
        </div>
        <div style="font-size:11px; text-transform:uppercase; color:var(--gold); margin-bottom:4px;">Connected Players (${(players || []).length}/5)</div>
        ${rows || '<div style="font-size:12px; color:var(--text-muted);">Waiting for players…</div>'}
        <div class="modal-actions" style="justify-content:space-between; margin-top:12px;">
          <button class="btn btn-danger btn-sm" id="ol-leave">Leave Room</button>
          ${info.isHost
            ? `<button class="btn btn-primary" id="ol-start-match" ${(players || []).length < 2 ? '' : ''}>⚔ Start Match (${(players || []).length}) →</button>`
            : `<span style="font-size:12px; color:#93c5fd; align-self:center;">Waiting for host to start…</span>`}
        </div>
      `;
      const copyBtn = $('ol-copy-link');
      if (copyBtn) copyBtn.addEventListener('click', () => {
        const url = PEER.getInviteUrl();
        const done = () => {
          copyBtn.textContent = '✓ Link Copied!';
          setTimeout(() => { if (copyBtn) copyBtn.textContent = '📋 Copy Invite Link'; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(done).catch(() => {
            try {
              const ta = document.createElement('textarea');
              ta.value = url; document.body.appendChild(ta); ta.select();
              document.execCommand('copy'); document.body.removeChild(ta);
            } catch {}
            done();
          });
        } else {
          try {
            const ta = document.createElement('textarea');
            ta.value = url; document.body.appendChild(ta); ta.select();
            document.execCommand('copy'); document.body.removeChild(ta);
          } catch {}
          done();
        }
      });
      const leaveBtn = $('ol-leave');
      if (leaveBtn) leaveBtn.addEventListener('click', () => { PEER.leaveRoom(); closeModal(); });
      const startBtn = $('ol-start-match');
      if (startBtn) startBtn.addEventListener('click', () => {
        const lp = PEER.getInfo().lobbyPlayers;
        if (!lp.length) return;
        STATE.resetState();
        const st = STATE.getState();
        const mappings = [];
        st.party = lp.map((p) => {
          const hero = STATE.createHero({
            name: p.name,
            race: p.race,
            classId: p.classId,
            color: p.color,
          });
          mappings.push({ peerId: p.peerId, heroUid: hero.uid });
          return hero;
        });
        ENGINE.startArena(st);
        PEER.startOnlineMatch(st, mappings);
        closeModal();
        showScreen('play');
        const myHero = STATE.getUnitById(PEER.getInfo().localHeroUid);
        if (myHero) renderer.centerOnTile(myHero.x, myHero.y);
        refreshAllUI();
        broadcastOnlineNow();
      });
    }

    function openOnlineModal(prefillCode = '') {
      const classes = Object.values(RULES.CLASSES);
      const races = Object.values(RULES.RACES);
      let draft = {
        name: 'Player',
        race: 'human',
        classId: 'fighter',
        color: SWATCH_COLORS[Math.floor(Math.random() * SWATCH_COLORS.length)],
      };
      openModal(`
        <h3>🌐 Online Room (No Account Needed)</h3>
        <p style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">
          Play on separate phones or computers with a 4-letter Room Code (up to 5 players).
        </p>
        <div id="ol-setup-body">
          <div class="form-grid" style="margin-bottom:10px;">
            <div class="field"><label>Your Hero Name</label><input id="ol-name" type="text" maxlength="18" value="${escapeHtml(draft.name)}" style="width:100%;" /></div>
            <div class="field"><label>Class</label><select id="ol-class" style="width:100%;">${classes.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join('')}</select></div>
            <div class="field"><label>Race</label><select id="ol-race" style="width:100%;">${races.map((r) => `<option value="${r.id}">${r.name}</option>`).join('')}</select></div>
            <div class="field"><label>Color</label><div style="display:flex; gap:6px; flex-wrap:wrap; padding-top:4px;">${SWATCH_COLORS.map((c) => `<button type="button" class="color-swatch ${c === draft.color ? 'selected' : ''}" data-ol-col="${c}" style="background:${c};"></button>`).join('')}</div></div>
          </div>
          <div style="display:flex; flex-direction:column; gap:8px; margin-top:8px;">
            <button class="btn btn-primary" id="ol-host-btn" style="width:100%; min-height:44px;">👑 Host New Room</button>
            <div style="display:flex; gap:6px;">
              <input id="ol-code-input" type="text" maxlength="4" placeholder="CODE" value="${escapeHtml(prefillCode)}" style="flex:1; text-transform:uppercase; font-family:Consolas,monospace; font-size:16px; text-align:center; letter-spacing:0.2em;" />
              <button class="btn" id="ol-join-btn" style="min-height:44px; min-width:120px; border-color:#60a5fa; color:#dbeafe;">Join Room →</button>
            </div>
            <div id="ol-err" style="color:#f87171; font-size:12px; min-height:16px;"></div>
          </div>
          <div class="modal-actions"><button class="btn" id="ol-close">Cancel</button></div>
        </div>
        <div id="online-lobby-list" class="hidden"></div>
      `);
      const readDraft = () => {
        draft.name = ($('ol-name')?.value || 'Player').trim() || 'Player';
        draft.classId = $('ol-class')?.value || 'fighter';
        draft.race = $('ol-race')?.value || 'human';
        return { ...draft };
      };
      $('modal-card').querySelectorAll('[data-ol-col]').forEach((sw) => sw.addEventListener('click', () => {
        draft.color = sw.dataset.olCol;
        $('modal-card').querySelectorAll('[data-ol-col]').forEach((x) => x.classList.toggle('selected', x === sw));
      }));
      $('ol-close').addEventListener('click', () => closeModal());
      $('ol-host-btn').addEventListener('click', async () => {
        $('ol-err').textContent = 'Creating room…';
        $('ol-host-btn').disabled = true;
        try {
          const res = await PEER.hostRoom(readDraft());
          $('ol-setup-body').classList.add('hidden');
          $('online-lobby-list').classList.remove('hidden');
          renderOnlineLobbyList(res.roomCode, PEER.getInfo().lobbyPlayers);
        } catch (err) {
          $('ol-err').textContent = err.message;
          $('ol-host-btn').disabled = false;
        }
      });
      $('ol-join-btn').addEventListener('click', async () => {
        const code = ($('ol-code-input').value || '').trim().toUpperCase();
        $('ol-err').textContent = 'Connecting to room…';
        $('ol-join-btn').disabled = true;
        try {
          const res = await PEER.joinRoom(code, readDraft(), (statusMsg) => {
            if ($('ol-err')) $('ol-err').textContent = statusMsg;
          });
          $('ol-setup-body').classList.add('hidden');
          $('online-lobby-list').classList.remove('hidden');
          renderOnlineLobbyList(res.roomCode, PEER.getInfo().lobbyPlayers);
        } catch (err) {
          $('ol-err').textContent = err.message;
          $('ol-join-btn').disabled = false;
        }
      });
    }

  function showVictoryScreen() {
    const st = STATE.getState();
    showScreen('end');
    const ranked = [...st.party].sort((a, b) =>
      (b.uid === st.winnerUid ? 100000 : 0) - (a.uid === st.winnerUid ? 100000 : 0)
      || (b.level * 100 + b.gold + b.monsterKills * 40 + b.playerKills * 60) - (a.level * 100 + a.gold + a.monsterKills * 40 + a.playerKills * 60)
    );
    const winner = ranked[0];
    $('end-card').innerHTML = `
      <div class="title-crest">👑</div>
      <h1 style="font-size:38px; letter-spacing:.08em;">${escapeHtml(winner?.name || 'HERO')} WINS!</h1>
      <div class="title-sub">Slayer of Malakor the Evil Wizard</div>
      <div style="margin:18px 0;">
        ${ranked.map((h, i) => `
          <div class="leaderboard-row ${i === 0 ? 'winner' : ''}">
            <div style="display:flex; align-items:center; gap:10px;">
              <strong style="width:20px; color:var(--gold-bright);">#${i + 1}</strong>
              <span style="font-size:18px;">${h.icon}</span>
              <div>
                <div style="font-weight:700; color:${h.color};">${escapeHtml(h.name)} (L${h.level})</div>
                <div style="font-size:11px; color:var(--text-muted);">Monsters: ${h.monsterKills} • PvP KOs: ${h.playerKills} • Deaths: ${h.deaths}</div>
              </div>
            </div>
            <strong style="color:#fde68a;">${h.gold}g</strong>
          </div>`).join('')}
      </div>
      <div class="title-actions">
        <button id="end-again" class="btn btn-primary btn-lg">⚔ Play Again</button>
        <button id="end-title" class="btn btn-lg">← Title Screen</button>
      </div>
    `;
    $('end-again').addEventListener('click', startQuickFFA);
    $('end-title').addEventListener('click', () => showScreen('title'));
  }

  function openModal(html, locked = false) {
    if (renderer && renderer.resetInput) renderer.resetInput();
    modalOpenedAt = performance.now();
    $('modal-card').innerHTML = html;
    $('modal-root').dataset.locked = locked ? '1' : '';
    $('modal-root').classList.remove('hidden');
  }

  function closeModal() {
    $('modal-root').classList.add('hidden');
    $('modal-root').dataset.locked = '';
    if (renderer && renderer.resetInput) renderer.resetInput();
  }

  function showPassBanner(hero) {
    if (isOnline()) return;
    if (!STATE.getState().settings.showPassBanner || STATE.getState().party.length <= 1) return;
    $('pass-banner-name').textContent = `${hero.icon} ${hero.name} (${RULES.CLASSES[hero.classId].name})`;
    $('pass-banner').classList.remove('hidden');
    clearTimeout(passTimer);
    passTimer = setTimeout(hidePassBanner, 1700);
  }

  function hidePassBanner() {
    $('pass-banner').classList.add('hidden');
    clearTimeout(passTimer);
  }

  function showDiceToast(value, title, detail, kind = 'normal', duration = 1700) {
    if (STATE.getState().settings.fastDice && duration > 900) duration = 900;
    const face = $('dice-face');
    face.textContent = value;
    face.style.fontSize = String(value).length > 3 ? '16px' : '22px';
    face.className = `die-face ${kind === 'crit' ? 'crit' : kind === 'fail' ? 'fail' : ''}`;
    $('dice-title').textContent = title;
    $('dice-detail').textContent = detail;
    $('dice-toast').classList.remove('hidden');
    clearTimeout(diceTimer);
    diceTimer = setTimeout(() => $('dice-toast').classList.add('hidden'), duration);
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // ==================== FIGHT-TO-THE-FINISH DUEL (PvE & PvP!) ====================
  function startMonsterDuel(hero, monster, openingMove, isAmbush = false) {
    if (renderer && renderer.resetInput) renderer.resetInput();
    isBusy = false;
    const st = STATE.getState();
    const isPvp = monster.team === 'player';
    st.lastKillLoot = null;
    hero.hasAction = true;
    hero.hasBonusAction = true;
    hero.usedUnbreakableThisFight = false;
    hero.usedDemonSpawnThisFight = false;
    hero.usedDeathdealerStunThisTurn = false;
    hero.usedQuickJabThisTurn = false;
    hero.quickJabUsesThisTurn = 0;
    hero.cooldowns = {};
    if (hero.classId === 'wizard') {
      hero.maxMagicArmor = ENGINE.getWizardMaxMagicArmor(hero);
      hero.magicArmor = hero.maxMagicArmor;
    }
    hero.maxHolyArmor = ENGINE.getHolyArmorMax(hero);
    hero.holyArmor = hero.maxHolyArmor;
    if (isPvp) {
      monster.hasAction = true;
      monster.hasBonusAction = true;
      monster.usedUnbreakableThisFight = false;
      monster.usedDemonSpawnThisFight = false;
      monster.usedDeathdealerStunThisTurn = false;
      monster.usedQuickJabThisTurn = false;
      monster.quickJabUsesThisTurn = 0;
      monster.cooldowns = {};
      if (monster.classId === 'wizard') {
        monster.maxMagicArmor = ENGINE.getWizardMaxMagicArmor(monster);
        monster.magicArmor = monster.maxMagicArmor;
      }
      monster.maxHolyArmor = ENGINE.getHolyArmorMax(monster);
      monster.holyArmor = monster.maxHolyArmor;
    }
    activePopover = null;
    resetToMoveMode();

    // During PvP, the DEFENDER (player being attacked) goes FIRST!
    duel = {
      pvp: isPvp,
      isAmbush,
      left: hero,
      right: monster,
      turnSide: isPvp ? 'right' : 'left',
      hero: isPvp ? monster : hero,
      monster: isPvp ? hero : monster,
      round: 1,
      log: [{ text: isPvp ? `${hero.name} attacks ${monster.name}! ${monster.name} (defender) goes first!` : `${hero.name} engages ${monster.name} in mortal combat!`, kind: 'sys' }],
      busy: false,
      ended: null, // 'win' | 'loss' | 'retreat' | null
      flashLeft: '',
      flashRight: '',
      flashHero: '',
      flashMonster: '',
      lootSummary: null,
    };

    $('duel-overlay').classList.remove('hidden');
    renderDuel();
    if (isOnline()) broadcastOnlineNow();

    // Immediately execute opening move only in PvE (in PvP the defender acts first!)
    if (openingMove && !isPvp) {
      setTimeout(() => {
        if (!duel || duel.ended) return;
        if (openingMove.kind === 'weapon') performDuelWeaponAttack();
        else if (openingMove.kind === 'throw') performDuelConsumable(openingMove.entry.uid);
        else if (openingMove.kind === 'ability') performDuelAbility(openingMove.abId, openingMove.fromScroll, openingMove.scrollUid);
      }, 120);
    }
  }

  function duelLog(text, kind = 'sys', detail = '') {
    if (!duel) return;
    duel.log.unshift({ text, kind, detail });
    if (duel.log.length > 40) duel.log.pop();
  }

  function duelFlash(side, kind) {
    if (!duel) return;
    if (duel.pvp) {
      const targetIsLeft = (side === 'hero') === (duel.turnSide === 'left');
      if (targetIsLeft) duel.flashLeft = kind; else duel.flashRight = kind;
    } else {
      if (side === 'hero') duel.flashHero = kind; else duel.flashMonster = kind;
    }
    renderDuel();
    setTimeout(() => {
      if (!duel) return;
      if (duel.pvp) { duel.flashLeft = ''; duel.flashRight = ''; }
      else { duel.flashHero = ''; duel.flashMonster = ''; }
      renderDuel();
    }, 360);
  }

  function statusChipsHtml(unit) {
    const sts = unit.statuses || [];
    const stacks = unit.burnStacks || [];
    const bStacks = unit.bleedStacks || [];
    if (!sts.length && !stacks.length && !bStacks.length) return `<span style="font-size:10.5px; color:var(--text-muted);">No active effects</span>`;
    const stackChip = stacks.length
      ? `<span class="status-chip" style="border-color:#f97316; color:#f97316;" title="Stacking Dragonfire burn">🔥 Fire Stacks (${stacks.reduce((s, b) => s + (b.dmg || 1), 0)}/t • ${stacks.length})</span>`
      : '';
    const bleedChip = bStacks.length
      ? `<span class="status-chip" style="border-color:#e11d48; color:#fb7185;" title="Stacking Necromancer bleed">🩸 Bleed Stacks (${bStacks.reduce((s, b) => s + (b.dmg || 1), 0)}/t • ${bStacks.length})</span>`
      : '';
    return stackChip + bleedChip + sts.map((s) => {
      const info = RULES.STATUS_INFO[s.id];
      const durTxt = s.id === 'blocking'
        ? `${unit.shieldArmor || 0} arm • ${s.duration}t`
        : (s.id === 'crippled' || s.id === 'malice' || s.id === 'rogue_dodge' || s.id === 'battle_rage') ? `${s.charges ?? s.duration} atk` : `${s.duration}t`;
      return `<span class="status-chip" style="border-color:${info?.color || '#fff'}; color:${info?.color || '#fff'};" title="${info?.desc || ''}">${info?.icon || ''} ${info?.name || s.id} (${durTxt})</span>`;
    }).join('');
  }

  function checkDuelOutcome() {
    if (!duel) return true;
    const st = STATE.getState();
    if (duel.monster.hp <= 0 || st.screen === 'victory') {
      duel.ended = 'win';
      duel.lootSummary = st.lastKillLoot || null;
      AUDIO.levelUp();
      duelLog(`🏆 ${duel.hero.name} DEFEATED ${duel.monster.name}!`, 'crit');
      renderDuel();
      return true;
    }
    if (duel.hero.hp <= 0 || duel.hero.needsRespawn) {
      duel.ended = 'loss';
      AUDIO.trap();
      duelLog(`💀 ${duel.hero.name} was slain by ${duel.monster.name}!`, 'hit');
      renderDuel();
      return true;
    }
    if (duel.hero.pendingAutoRetreat || (duel.pvp && duel.monster.pendingAutoRetreat)) {
      const retreatingHero = duel.hero.pendingAutoRetreat ? duel.hero : duel.monster;
      retreatingHero.pendingAutoRetreat = false;
      duel.ended = 'retreat';
      AUDIO.spell();
      duelLog(`⚡ ${retreatingHero.name} retreats from battle at ${retreatingHero.hp} HP (Lightning Boots)!`, 'spell');
      renderDuel();
      return true;
    }
    return false;
  }

  function potionBottleSvg(color) {
    const fills = {
      blue:   { top: '#93c5fd', bot: '#1d4ed8', glow: '#60a5fa' },
      cyan:   { top: '#bae6fd', bot: '#0284c7', glow: '#38bdf8' },
      purple: { top: '#e9d5ff', bot: '#7e22ce', glow: '#c084fc' },
      red:    { top: '#fca5a5', bot: '#b91c1c', glow: '#f87171' },
      yellow: { top: '#fef08a', bot: '#ca8a04', glow: '#facc15' },
      green:  { top: '#bbf7d0', bot: '#15803d', glow: '#4ade80' },
      amber:  { top: '#fde68a', bot: '#b45309', glow: '#f59e0b' },
    }[color] || { top: '#cbd5e1', bot: '#475569', glow: '#94a3b8' };
    return `<svg width="30" height="36" viewBox="0 0 30 36" aria-hidden="true">
      <defs>
        <linearGradient id="pot_${color}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${fills.top}" />
          <stop offset="100%" stop-color="${fills.bot}" />
        </linearGradient>
      </defs>
      <rect x="11" y="2" width="8" height="4" rx="1" fill="#b48a5a" stroke="#6b4e2e" stroke-width="1"/>
      <path d="M10 6 h10 v4 l7 10 a8 8 0 0 1 -7 12 h-10 a8 8 0 0 1 -7 -12 l7 -10 z" fill="rgba(15,15,24,0.85)" stroke="rgba(255,255,255,0.65)" stroke-width="1.4"/>
      <path d="M7.5 21 c2.5 -2, 12.5 -2, 15 0 l1 1 a6.5 6.5 0 0 1 -5.8 9 h-5.4 a6.5 6.5 0 0 1 -5.8 -9 z" fill="url(#pot_${color})" />
      <path d="M9 17 q-2 4 -1 8" stroke="rgba(255,255,255,0.55)" stroke-width="1.4" fill="none" stroke-linecap="round"/>
    </svg>`;
  }

  function buildDuelPlayerCardHtml(p, isInteractive, flashCls, showTurnBadge) {
    const pHpPct = Math.max(0, Math.min(100, (p.hp / Math.max(1, p.maxHp)) * 100));
    const pAC = ENGINE.getUnitAC(p);
    const pw = ENGINE.getWeapon(p);
    const pSec = RULES.ITEMS[p.equipment.secondary];
    const pSlotText = Object.entries(p.maxSpellSlots || {}).map(([l, m]) => `L${l}: ${p.spellSlots[l] || 0}/${m}`).join(' • ');
    const pInv = (p.inventory || []).map((it) => ({ uid: it.uid, id: it.id, data: RULES.ITEMS[it.id] })).filter((x) => x.data);
    const pOther = pInv.filter((x) => x.data.slot === 'consumable' && !x.data.bottleColor && !String(x.data.effect || '').startsWith('restore_') && !['heal', 'cure_poison'].includes(x.data.effect) && x.data.disallowedClass !== p.classId);
    const disabledAttr = (cond) => (!isInteractive || cond) ? 'disabled' : '';
    return `
      <div class="duel-card ${flashCls}" style="border-color:${p.color}; ${showTurnBadge && isInteractive ? `box-shadow:0 0 18px ${p.color}55;` : showTurnBadge ? 'opacity:0.86;' : ''}">
        <div class="duel-card-top">
          <div class="duel-avatar" style="border-color:${p.color}; background:${p.color}28;">${p.icon}</div>
          <div style="min-width:0; flex:1;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <div style="font-family:var(--font-display); font-size:18px; color:var(--gold-bright);">${escapeHtml(p.name)}</div>
              ${showTurnBadge ? `<span class="badge" style="color:${isInteractive ? '#4ade80' : 'var(--text-muted)'}; border:1px solid ${isInteractive ? '#4ade80' : 'var(--border-subtle)'};">${isInteractive ? 'YOUR TURN' : 'WAITING'}</span>` : ''}
            </div>
            <div style="font-size:11.5px; color:var(--text-muted);">L${p.level} ${RULES.RACES[p.race].name} ${RULES.CLASSES[p.classId].name} • <strong style="color:#fde68a;">${p.gold}g</strong></div>
            <div style="display:flex; gap:8px; margin-top:3px; font-size:11px; flex-wrap:wrap; align-items:center;">
              <span>AC <strong style="color:var(--blue);">${pAC}</strong></span>
              <span>ATK <strong>${DICE.formatMod(ENGINE.getAttackBonus(p))}</strong></span>
              ${ENGINE.getSetBonus(p).label ? `<span class="badge" style="color:${ENGINE.getSetBonus(p).color}; border:1px solid ${ENGINE.getSetBonus(p).color};">${ENGINE.getSetBonus(p).label}</span>` : ''}
              ${p.classId === 'necromancer' && ENGINE.getNecroLifesteal(p) > 0 ? `<span class="badge" style="color:#f472b6; border:1px solid #f472b6;">🩸 +${ENGINE.getNecroLifesteal(p)} HP/atk</span>` : ''}
              ${ENGINE.hasEquipFlag(p, 'manaShield') ? `<span class="badge" style="color:#60a5fa; border:1px solid #60a5fa;">🔮 Magic Shield</span>` : ''}
              ${pSlotText ? `<span style="color:var(--purple);">${pSlotText}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="duel-hp-wrap">
          <div style="display:flex; justify-content:space-between; font-size:12px;">
            <strong>HP</strong>
            <strong style="color:${pHpPct > 50 ? '#4ade80' : pHpPct > 25 ? '#facc15' : '#f87171'};">${p.hp} / ${p.maxHp}</strong>
          </div>
          <div class="duel-hp-bar">
            <div class="duel-hp-fill" style="width:${pHpPct}%; background:${pHpPct > 50 ? 'linear-gradient(90deg,#16a34a,#4ade80)' : pHpPct > 25 ? 'linear-gradient(90deg,#ca8a04,#facc15)' : 'linear-gradient(90deg,#b91c1c,#f87171)'};"></div>
          </div>
        </div>
        ${p.classId === 'wizard' ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#bae6fd;">🛡 Magic Armor</strong><strong style="color:#38bdf8;">${p.magicArmor || 0} / ${p.maxMagicArmor || ENGINE.getWizardMaxMagicArmor(p)}</strong></div><div class="duel-hp-bar" style="height:10px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, ((p.magicArmor || 0) / Math.max(1, p.maxMagicArmor || ENGINE.getWizardMaxMagicArmor(p))) * 100))}%; background:linear-gradient(90deg,#0369a1,#38bdf8);"></div></div></div>` : ''}
        ${(ENGINE.hasStatus(p, 'blocking') && (p.shieldArmor || 0) > 0) ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#fde68a;">🛡 Shield Armor (${ENGINE.getStatus(p, 'blocking')?.duration || 0}t)</strong><strong style="color:#fbbf24;">${p.shieldArmor || 0} / ${p.maxShieldArmor || p.maxStamina || p.shieldArmor}</strong></div><div class="duel-hp-bar" style="height:10px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, ((p.shieldArmor || 0) / Math.max(1, p.maxShieldArmor || p.maxStamina || 1)) * 100))}%; background:linear-gradient(90deg,#b45309,#fbbf24);"></div></div></div>` : ''}
        ${(p.maxHolyArmor || ENGINE.getHolyArmorMax(p)) > 0 ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#fef08a;">✨ Holy Armor</strong><strong style="color:#facc15;">${p.holyArmor || 0} / ${p.maxHolyArmor || ENGINE.getHolyArmorMax(p)}</strong></div><div class="duel-hp-bar" style="height:10px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, ((p.holyArmor || 0) / Math.max(1, p.maxHolyArmor || ENGINE.getHolyArmorMax(p))) * 100))}%; background:linear-gradient(90deg,#ca8a04,#fde047);"></div></div></div>` : ''}
        ${p.usesStamina ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#fde68a;">⚡ Stamina</strong><strong style="color:#fbbf24;">${p.stamina} / ${p.maxStamina}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.stamina / Math.max(1, p.maxStamina)) * 100))}%; background:linear-gradient(90deg,#b45309,#fbbf24);"></div></div></div>` : ''}
        ${p.usesSpirit ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#bae6fd;">✨ Spirit</strong><strong style="color:#38bdf8;">${p.spirit} / ${p.maxSpirit}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.spirit / Math.max(1, p.maxSpirit)) * 100))}%; background:linear-gradient(90deg,#0284c7,#38bdf8);"></div></div></div>` : ''}
        ${p.usesMana ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#bfdbfe;">💧 Mana</strong><strong style="color:#60a5fa;">${p.mana} / ${p.maxMana}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.mana / Math.max(1, p.maxMana)) * 100))}%; background:linear-gradient(90deg,#1d4ed8,#60a5fa);"></div></div></div>` : ''}
        ${p.usesDex ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#bbf7d0;">🍃 Dexterity</strong><strong style="color:#4ade80;">${p.dex} / ${p.maxDex}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.dex / Math.max(1, p.maxDex)) * 100))}%; background:linear-gradient(90deg,#15803d,#4ade80);"></div></div></div>` : ''}
        ${p.usesCorruption ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#f3e8ff;">💀 Corruption</strong><strong style="color:#c084fc;">${p.corruption} / ${p.maxCorruption}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.corruption / Math.max(1, p.maxCorruption)) * 100))}%; background:linear-gradient(90deg,#7e22ce,#c084fc);"></div></div></div>` : ''}
        ${p.usesFocus ? `<div class="duel-hp-wrap"><div style="display:flex; justify-content:space-between; font-size:11.5px;"><strong style="color:#fde68a;">🎯 Focus</strong><strong style="color:#f59e0b;">${p.focus} / ${p.maxFocus}</strong></div><div class="duel-hp-bar" style="height:12px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (p.focus / Math.max(1, p.maxFocus)) * 100))}%; background:linear-gradient(90deg,#b45309,#f59e0b);"></div></div></div>` : ''}
        ${p.wolves?.length ? `<div style="padding:5px 8px; border-radius:7px; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.45); display:flex; flex-direction:column; gap:3px;">${p.wolves.map((wf, i) => `<div style="font-size:11px;"><div style="display:flex; justify-content:space-between;"><strong>${wf.icon || '🐺'} ${wf.name}${p.wolves.length > 1 ? ` ${i + 1}` : ''}</strong><span style="color:#fde68a;">${wf.hp}/${wf.maxHp} HP • ${wf.dynamicBaseDmg ? ENGINE.getBaseWeaponDamage(p) : wf.dmg} dmg/t</span></div><div class="duel-hp-bar" style="height:6px; margin-top:2px;"><div class="duel-hp-fill" style="width:${Math.max(0, Math.min(100, (wf.hp / Math.max(1, wf.maxHp)) * 100))}%; background:linear-gradient(90deg,${wf.isDemon ? '#7e22ce,#e879f9' : '#78716c,#fde68a'});"></div></div></div>`).join('')}</div>` : ''}
        <div><div style="font-size:10px; text-transform:uppercase; color:var(--gold); margin-bottom:3px;">Active Effects</div><div class="duel-effects">${statusChipsHtml(p)}</div></div>
        <div>
          <div style="font-size:10px; text-transform:uppercase; color:var(--gold); margin-bottom:4px;">${isInteractive ? 'Click an Action or Ability' : 'Abilities'}</div>
          <div class="duel-ability-list">
            ${p.classId !== 'wizard' && p.classId !== 'necromancer' && p.classId !== 'hunter' ? `
            <button class="duel-ab-item" ${isInteractive ? 'id="da-weapon"' : ''} style="border-color:${p.color}88;" ${disabledAttr(!p.hasAction)}>
              <div class="duel-ab-head"><strong style="color:${rarityColor(pw)};">${pw.icon} ${pw.name}</strong><span class="sc-tag">ACT</span></div>
              <div style="font-size:10.5px; color:var(--text-muted);">${pw.flatDamage !== undefined ? (() => { const tot = ENGINE.getBaseWeaponDamage(p, pw); const resB = ENGINE.getResourceWeaponBonus(p); const eqB = ENGINE.getEquipBonus(p, 'bonusBaseWeaponDmg'); const extras = []; if (eqB > 0) extras.push(`+${eqB} gear`); if (resB > 0) extras.push(`+${resB} res`); if (pw.baseDmgMult) extras.push(`×${pw.baseDmgMult}`); return `Deals ${tot} flat dmg${extras.length ? ` (${pw.flatDamage} ${extras.join(' ')})` : ''}`; })() : `${DICE.formatMod(ENGINE.getAttackBonus(p))} hit • ${pw.damage} dmg`}</div>
            </button>` : ''}
            ${p.abilities.map((id) => {
              const ab = ENGINE.resolveAbilityForHero(p, id);
              if (!ab) return `<button class="duel-ab-item" disabled style="opacity:0.45;"><div class="duel-ab-head"><strong>💍 —</strong><span class="sc-tag">EMPTY</span></div><div style="font-size:10.5px; color:var(--text-muted);">No ring equipped (Ability 3 blank).</div></button>`;
              if (ab.kind === 'teleport') return '';
              const cd = (ab.kind === 'spirit_smite' && ENGINE.hasEquipFlag(p, 'holyVengeance') && p.hp < p.maxHp / 2) ? 0 : (p.cooldowns?.[ab.id] || 0);
              const exRem = ENGINE.hasEquipFlag(p, 'exorciseRemaining');
              const sprCost = ab.spiritCostAll ? (exRem ? Math.max(1, p.spirit || 0) : (p.maxSpirit || 10)) : ENGINE.getAbilityCost(p, ab.spiritCost || 0);
              const manaCost = ab.manaCostHalfMax ? Math.ceil((p.maxMana || 10) / 2) : ENGINE.getAbilityCost(p, ab.manaCost || 0);
              const dexCost = ENGINE.getAbilityCost(p, ab.dexCost || 0);
              const corCost = ENGINE.getAbilityCost(p, ab.corruptionCost || 0);
              const focCost = ab.focusCostAllMax ? (ENGINE.hasEquipFlag(p, 'wolfUsesAvailableFocus') ? Math.max(1, p.focus || 0) : (p.maxFocus || 10)) : ENGINE.getAbilityCost(p, ab.focusCost || 0);
              const stmCost = ENGINE.getAbilityCost(p, ab.staminaCost || 0);
              const noDex = dexCost > 0 && !ENGINE.hasDex(p, dexCost);
              const noCor = corCost > 0 && !ENGINE.hasCorruption(p, corCost);
              const noFoc = focCost > 0 && !ENGINE.hasFocus(p, focCost);
              const noSlot = ab.slotLevel > 0 && !ENGINE.hasSpellSlot(p, ab.slotLevel);
              const noStam = stmCost > 0 && !ENGINE.hasStamina(p, stmCost);
              const noSpr = sprCost > 0 && !ENGINE.hasSpirit(p, sprCost);
              const noMana = manaCost > 0 && !ENGINE.hasMana(p, manaCost);
              const isSilenced = ENGINE.hasStatus(p, 'silenced');
              const noAct = (ab.actionType === 'action' && !p.hasAction) || (ab.actionType === 'bonus' && !p.hasBonusAction);
              const usedOnce = ab.oncePerRound && (p.quickJabUsesThisTurn || 0) >= (ENGINE.hasEquipFlag(p, 'quickJabTwicePerTurn') ? 2 : 1);
              const costLabel = stmCost > 0 ? `${stmCost} STM` : dexCost > 0 ? `${dexCost} DEX` : p.usesCorruption ? `${corCost} COR` : p.usesFocus ? `${focCost} FOC` : sprCost > 0 ? `${sprCost} SPR` : p.usesMana ? `${manaCost} MP` : (ab.slotLevel ? `L${ab.slotLevel}` : (cd > 0 ? `CD ${cd}` : ab.actionType.toUpperCase()));
              const spBonus = ENGINE.getEquipBonus(p, 'bonusSpellDmg');
              let dynamicDesc = ab.desc;
              if (ab.kind === 'wizard_bolt') dynamicDesc = `Deals ${ENGINE.getBaseWeaponDamage(p, pw)} dmg.`;
              else if (ab.kind === 'shadow_bolt') dynamicDesc = `Deals ${ENGINE.getBaseWeaponDamage(p, pw) * 2} dmg (2× Bolt, Dark Wizard Robe).`;
              else if (ab.kind === 'mindscorch') dynamicDesc = `Drains ALL opponent resources (3-turn CD, Corrupted Wizard).`;
              else if (ab.kind === 'hunter_fire_bow') {
                const bDmg = ENGINE.getBaseWeaponDamage(p, pw);
                const tBonus = ENGINE.getEquipBonus(p, 'bonusBowAndFocusedDmg');
                const tReady = ENGINE.hasStatus(p, 'tracking_shot');
                const baseOut = tReady ? (pw.trueshotTrackingDmg || (bDmg + Math.ceil(bDmg / 2))) : bDmg;
                const notes = [];
                if (tBonus > 0) notes.push(`+${tBonus} Paws`);
                if (pw.d6PctBonusOnBase) notes.push('+d6×10%');
                if (pw.burnPctOfBase) notes.push(`+${Math.max(1, Math.ceil(bDmg * pw.burnPctOfBase))} Burn/t × ${pw.burnTurns || 3}t`);
                dynamicDesc = `${tReady ? 'TRACKED! ' : ''}Deals ${tBonus > 0 ? Math.round(baseOut + tBonus) : baseOut} dmg${notes.length ? ` (${notes.join(', ')})` : ''}.`;
              } else if (ab.kind === 'hunter_focused_shot') {
                const bDmg = ENGINE.getBaseWeaponDamage(p, pw);
                const tBonus = ENGINE.getEquipBonus(p, 'bonusBowAndFocusedDmg');
                const fullD6 = ENGINE.hasEquipFlag(p, 'focusedShotFullD6');
                const cd1 = ENGINE.hasEquipFlag(p, 'focusedShotCooldown1');
                dynamicDesc = `${bDmg} bow dmg + ${fullD6 ? 'full d6' : '½ of d6 (rounded down)'}${tBonus > 0 ? ` + ${tBonus}` : ''}${cd1 ? ' • 1t CD' : ''}.`;
              } else if (ab.kind === 'hunter_tracking_shot') {
                const bDmg = ENGINE.getBaseWeaponDamage(p, pw);
                const gDmg = ENGINE.getEquipBonus(p, 'trackingShotDmg');
                dynamicDesc = `${gDmg > 0 ? `Deals ${gDmg} dmg! ` : ''}Next Fire Bow deals ${pw.trueshotTrackingDmg || (bDmg + Math.ceil(bDmg / 2))} dmg.`;
              } else if (ab.kind === 'hunter_summon_wolf') {
                const wt = ENGINE.getHunterWolfTier(p);
                const isBear = !!ab.isBear || ENGINE.hasEquipFlag(p, 'summonBear');
                const m = isBear ? 1.5 : 1;
                const bHp = Math.ceil(wt.hp * m);
                const bDmg = Math.ceil(wt.dmg * m);
                const cName = isBear ? 'Bear' : 'Wolf';
                const wp = ENGINE.hasEquipFlag(p, 'wolfUsesAvailableFocus');
                const pct = wp ? Math.min(1, focCost / Math.max(1, p.maxFocus || 10)) : 1;
                const estHp = Math.max(1, Math.round(bHp * pct));
                dynamicDesc = wp ? `Costs available Focus (${focCost}): ${cName} (${estHp} HP — ${Math.round(pct * 100)}%, ${bDmg} dmg/t, 70% acc).` : `Costs MAX Focus (${focCost}): ${cName} (${bHp} HP, ${bDmg} dmg/t, 70% acc)${isBear ? ' [1.5× stats]' : ''}.`;
              } else if (ab.kind === 'bleed_chain') {
                const notes = [];
                if (ENGINE.getEquipBonus(p, 'bleedRestoresCor') > 0) notes.push(`+${ENGINE.getEquipBonus(p, 'bleedRestoresCor')} COR`);
                if (ENGINE.hasEquipFlag(p, 'bleedHealsCaster')) notes.push('heals caster');
                dynamicDesc = `1 dmg + roll d6 (5–6 adds +1 Bleed/t × 2t, stacks!)${notes.length ? ` • ${notes.join(' • ')}` : ''}.`;
              } else if (ab.kind === 'necro_shadowbolt') dynamicDesc = `Deals ${ab.flatDmg || 10} base dmg (Amulet of Shadows).`;
              else if (ab.kind === 'malice_attack') dynamicDesc = ENGINE.hasEquipFlag(p, 'maliceFullReflect') ? `3 dmg; opponent reflects 100% of next attack (Deathstaff)!` : ab.desc;
              else if (ab.kind === 'discourage_debuff') dynamicDesc = ENGINE.hasEquipFlag(p, 'enhancedDiscourage') ? `3 dmg; target deals 25% dmg for 2 turns (Fearmonger)!` : ab.desc;
              else if (ab.kind === 'portal_escape') dynamicDesc = `Costs ${manaCost} MP to escape to any Safe Zone.`;
              else if (ab.kind === 'restore_magic_armor') dynamicDesc = `Refills Magic Armor to ${ENGINE.getWizardMaxMagicArmor(p)} (⅓ of ${p.maxHp} max HP, rounded up).`;
              else if (ab.kind === 'rogue_dodge_buff') dynamicDesc = `70% chance to dodge the next 2 incoming attacks!`;
              else if (ab.kind === 'flurry_3d6') dynamicDesc = ENGINE.hasEquipFlag(p, 'fullBladeFlurry') ? `Roll d6 three times; FULL dmg per die (Cloak of Fury)!` : ab.desc;
              else if (ab.kind === 'quick_jab_attack') dynamicDesc = ENGINE.hasEquipFlag(p, 'quickJabTwicePerTurn') ? `Strike + d6 (4–6 FREE atk) • 2×/turn (Assassin's Boots)!` : ab.desc;
              else if (ab.kind === 'cripple_debuff') dynamicDesc = ENGINE.hasEquipFlag(p, 'enhancedCripple') ? `Serrated Blade: Opponent’s next 3 attacks deal 25% dmg!` : ab.desc;
              else if (ab.id === 'necro_reincarnate') {
                const isV = ENGINE.hasEquipFlag(p, 'voidReincarnate');
                const enh = !isV && ENGINE.hasEquipFlag(p, 'enhancedReincarnate');
                dynamicDesc = isV ? `Active all fight: revive at 30% HP & 30% COR (Voidrobe)!` : enh ? `If killed in next 5 turns, revive at 75% HP & 75% COR (Deathrobe)!` : `If killed in next 3 turns, revive at 50% HP & 50% COR.`;
              }
              else if (ab.id === 'wizard_fireball') dynamicDesc = `${ab.flatDmg + spBonus} dmg + ${ab.burnDmg}/t burn × ${ab.burnTurns}t${spBonus ? ` (+${spBonus} staff)` : ''}.`;
              else if (ab.id === 'ring_pyroblast') dynamicDesc = `${ab.flatDmg + spBonus} dmg + ${ab.burnDmg}/t burn × ${ab.burnTurns}t${spBonus ? ` (+${spBonus} staff)` : ''}.`;
              else if (ab.id === 'ring_blizzard') dynamicDesc = `${ab.flatDmg + spBonus} dmg + Freezes target${spBonus ? ` (+${spBonus} staff)` : ''}.`;
              else if (ab.id === 'ring_inferno') dynamicDesc = `${ab.flatDmg + spBonus} dmg + ${ab.burnDmg}/t burn × ${ab.burnTurns}t${spBonus ? ` (+${spBonus} staff)` : ''}.`;
              else if (ab.id === 'ring_lightning_strike') dynamicDesc = `${ab.flatDmg + spBonus} dmg + Blinded (1t, -50% acc)${spBonus ? ` (+${spBonus} staff)` : ''}.`;
              else if (ab.id === 'ring_shock') dynamicDesc = `Roll 1d6${spBonus ? `+${spBonus}` : ''} lightning dmg.`;
              else if (ab.kind === 'spirit_smite') {
                const hvReady = ENGINE.hasEquipFlag(p, 'holyVengeance') && p.hp < p.maxHp / 2;
                dynamicDesc = `Deals ${Math.ceil((p.spirit || 0) / 3)} dmg (⅓ of ${p.spirit || 0} remaining Spirit rounded up)${hvReady ? ' • NO CD & heals 15%!' : ENGINE.hasEquipFlag(p, 'holyVengeance') ? ' • <50% HP: no CD & 15% heal' : ''}.`;
              } else if (ab.kind === 'spirit_restore') {
                const notes = [];
                if (ENGINE.getEquipBonus(p, 'restoreDealsDmgPct') > 0) notes.push('25% dmg to foe');
                if (ENGINE.hasEquipFlag(p, 'restoreCleansesNegatives')) notes.push('cleanses negatives');
                dynamicDesc = `Heal +${Math.ceil(p.maxHp / 2)} HP (ends turn)${notes.length ? ` • ${notes.join(' • ')}` : ''}.`;
              } else if (ab.kind === 'spirit_exorcise') {
                const drAll = ENGINE.hasEquipFlag(p, 'exorciseDrainsAllResource');
                const exRaw = exRem ? Math.min(p.spirit || 0, 30) : Math.min(p.maxSpirit || 0, 30);
                dynamicDesc = `${exRem ? `Spends remaining ${p.spirit || 0} SPR` : `Spends all ${p.maxSpirit} Spirit`} (${exRaw} base, cap 30): d6 5–6 full / 1–4 ½ dmg${drAll ? ' + drains ALL foe resources!' : '!'}`;
              }
              return `<button class="duel-ab-item" ${isInteractive ? `data-da-ab="${id}"` : ''} ${disabledAttr(isSilenced || cd > 0 || noSlot || noStam || noDex || noCor || noFoc || noSpr || noMana || noAct || usedOnce)}>
                <div class="duel-ab-head"><strong>${ab.icon} ${ab.name}</strong><span class="sc-tag" style="${ab.staminaCost ? 'background:rgba(251,191,36,0.2);color:#fde68a;' : dexCost > 0 ? 'background:rgba(74,222,128,0.2);color:#bbf7d0;' : p.usesCorruption ? 'background:rgba(192,132,252,0.2);color:#f3e8ff;' : p.usesFocus ? 'background:rgba(245,158,11,0.2);color:#fde68a;' : sprCost > 0 ? 'background:rgba(56,189,248,0.2);color:#bae6fd;' : p.usesMana ? 'background:rgba(96,165,250,0.2);color:#bfdbfe;' : ''}">${isSilenced ? 'SILENCED' : usedOnce ? 'USED' : cd > 0 ? `CD ${cd}` : costLabel}</span></div>
                <div style="font-size:10.5px; color:var(--text-muted);">${dynamicDesc}${noStam ? ' <span style="color:#f87171;">(Not enough Stamina)</span>' : ''}${noDex ? ' <span style="color:#f87171;">(Not enough Dexterity)</span>' : ''}${noCor ? ' <span style="color:#f87171;">(Not enough Corruption)</span>' : ''}${noFoc ? ' <span style="color:#f87171;">(Not enough Focus)</span>' : ''}${noSpr ? ' <span style="color:#f87171;">(Not enough Spirit)</span>' : ''}${noMana ? ' <span style="color:#f87171;">(Not enough Mana)</span>' : ''}</div>
              </button>`;
            }).join('')}
            ${pOther.map((c) => {
              const noAct = (c.data.actionType === 'action' && !p.hasAction) || (c.data.actionType === 'bonus' && !p.hasBonusAction);
              return `<button class="duel-ab-item" ${isInteractive ? `data-da-item="${c.uid}"` : ''} ${disabledAttr(noAct)}>
                <div class="duel-ab-head"><strong style="color:${rarityColor(c.data)};">${c.data.icon} ${c.data.name}</strong><span class="sc-tag">${c.data.actionType.toUpperCase()}</span></div>
                <div style="font-size:10.5px; color:var(--text-muted);">${c.data.desc}</div>
              </button>`;
            }).join('')}
            ${pSec ? `<button class="duel-ab-item" ${isInteractive ? 'id="da-swap"' : ''} ${disabledAttr(false)}><div class="duel-ab-head"><strong>⇄ Swap to ${pSec.name}</strong><span class="sc-tag">FREE</span></div></button>` : ''}
          </div>
        </div>
      </div>`;
  }

  function renderDuel() {
    const root = $('duel-overlay');
    if (!duel) { root.classList.add('hidden'); return; }
    const { hero, monster } = duel;
    const tierCol = RULES.TIER_COLORS[monster.tier] || monster.color || '#f87171';
    const heroHpPct = Math.max(0, Math.min(100, (hero.hp / Math.max(1, hero.maxHp)) * 100));
    const monHpPct = Math.max(0, Math.min(100, (monster.hp / Math.max(1, monster.maxHp)) * 100));
    const heroAC = ENGINE.getUnitAC(hero);
    const monAC = ENGINE.getUnitAC(monster);
    const w = ENGINE.getWeapon(hero);
    const sec = RULES.ITEMS[hero.equipment.secondary];
    const slotText = Object.entries(hero.maxSpellSlots || {})
      .map(([l, m]) => `L${l}: ${hero.spellSlots[l] || 0}/${m}`)
      .join(' • ');

    // Only show Healing Potion + this class's unique potion in battle!
    const uniquePotId = RULES.CLASS_POTIONS[hero.classId] || 'stamina_potion';
    const uniquePotMeta = RULES.ITEMS[uniquePotId] || { name: 'Potion', bottleColor: 'yellow' };
    const uniquePotLabel = {
      fighter: 'STAMINA', rogue: 'DEXTERITY', wizard: 'MANA',
      cleric: 'SPIRIT', necromancer: 'CORRUPTION', hunter: 'FOCUS',
    }[hero.classId] || 'POTION';
    const uniquePotColor = uniquePotMeta.bottleColor || 'yellow';
    const uniquePotTextCol = {
      blue: '#93c5fd', cyan: '#7dd3fc', purple: '#e9d5ff',
      yellow: '#fde047', green: '#86efac', amber: '#fcd34d',
    }[uniquePotColor] || '#fde047';
    const inv = (hero.inventory || []).map((it) => ({ uid: it.uid, id: it.id, data: RULES.ITEMS[it.id] })).filter((x) => x.data);
    const hpPotions = inv.filter((x) => x.data.effect === 'heal');
    const uniquePotions = inv.filter((x) => x.id === uniquePotId || x.data.effect === uniquePotMeta.effect);
    const teleportPotions = inv.filter((x) => x.data.effect === 'teleport_safe_zone');
    const otherConsumables = inv.filter((x) => x.data.slot === 'consumable' && !x.data.bottleColor && !String(x.data.effect || '').startsWith('restore_') && !['heal', 'cure_poison', 'teleport_safe_zone'].includes(x.data.effect));

    let bannerHtml = '';
    if (duel.ended === 'win') {
      const ls = duel.lootSummary;
      const lootLine = ls
        ? (ls.isBoss
          ? '👑 You slayed the Evil Wizard and WON the game! (+300g)'
          : `${ls.gold}g${ls.items?.length ? ` • Loot: ${ls.items.join(', ')}` : ''} ${ls.autoLooted ? '(Added to your inventory!)' : '(Dropped on the map tile!)'}`)
        : 'Monster defeated!';
      bannerHtml = `
        <div class="duel-result-banner">
          <div style="font-family:var(--font-display); font-size:20px; color:var(--gold-bright);">🏆 VICTORY — ${escapeHtml(monster.name)} Defeated!</div>
          <div style="font-size:12.5px; color:var(--text); margin:4px 0 10px;">${escapeHtml(lootLine)}</div>
          <button class="btn btn-primary" id="duel-finish-win">${STATE.getState().screen === 'victory' ? '👑 View Winner Leaderboard →' : 'End Turn →'}</button>
        </div>`;
    } else if (duel.ended === 'retreat') {
      bannerHtml = `
        <div class="duel-result-banner" style="border-color:#4ade80; background:rgba(74,222,128,0.12);">
          <div style="font-family:var(--font-display); font-size:20px; color:#86efac;">🥾 RETREATED!</div>
          <div style="font-size:12.5px; color:var(--text); margin:4px 0 10px;">Left at <strong>${hero.hp} HP</strong> — your <strong>Lightning Boots</strong> pulled you safely out of combat!</div>
          <button class="btn btn-primary" id="duel-finish-retreat">Continue Your Turn →</button>
        </div>`;
    } else if (duel.ended === 'loss') {
      bannerHtml = `
        <div class="duel-result-banner loss">
          <div style="font-family:var(--font-display); font-size:20px; color:#fca5a5;">💀 DEFEATED by ${escapeHtml(monster.name)}!</div>
          <div style="font-size:12.5px; color:var(--text-muted); margin:4px 0 10px;">You drop 50% of your gold and 1 random item on the battlefield. Choose a corner Safe Zone to respawn!</div>
          <button class="btn btn-danger" id="duel-finish-loss">Choose Respawn Corner →</button>
        </div>`;
    }

    const canAct = !duel.busy && !duel.ended && isMyDuelTurn();

    root.innerHTML = `
      <div class="duel-shell">
        <div class="duel-header">
          <h3>⚔ DUEL TO THE FINISH</h3>
          <div style="display:flex; align-items:center; gap:10px;">
            <span class="badge">Duel Round ${duel.round}</span>
            <span class="pip ${hero.hasAction ? 'ready-act' : ''}">ACT</span>
            <span class="pip ${hero.hasBonusAction ? 'ready-bon' : ''}">BONUS</span>
          </div>
        </div>

        ${bannerHtml ? '' : ''}

        <div class="duel-arena">
          ${duel.pvp
            ? buildDuelPlayerCardHtml(duel.left, canAct && duel.turnSide === 'left', duel.flashLeft, true)
            : buildDuelPlayerCardHtml(hero, canAct, duel.flashHero, false)}

          <!-- CENTER CLASH, LOG (or VICTORY/DEFEAT BANNER) & POTION BOTTLES -->
          <div class="duel-center">
            <div class="duel-vs">VS</div>
            ${duel.pvp && !duel.ended ? `<div class="badge" style="color:${hero.color}; border:1px solid ${hero.color}; margin-bottom:4px;">${isOnline() && hero.uid !== getLocalHeroUid() ? `Waiting for ${escapeHtml(hero.name)}…` : `${escapeHtml(hero.name)}’s Turn`}</div>` : ''}
            ${duel.ended
              ? `<div style="width:100%; flex:1; display:flex; flex-direction:column; justify-content:center;">${bannerHtml}</div>`
              : `<div style="font-size:10.5px; color:var(--text-muted); text-align:center;">Fight until one side falls!</div>
                 <div class="duel-log">
                   ${duel.log.map((l) => `<div class="duel-log-line ${l.kind}"><div>${escapeHtml(l.text)}</div>${l.detail ? `<div class="log-detail">${escapeHtml(l.detail)}</div>` : ''}</div>`).join('')}
                 </div>`
            }
            <div class="potion-tray">
              <button class="potion-bottle-btn red" id="pot-red" ${!canAct || !hero.hasAction || !hpPotions.length ? 'disabled' : ''} title="Health Potion (Ends Turn): Restore HP">
                <span class="potion-qty">×${hpPotions.length}</span>
                ${potionBottleSvg('red')}
                <span class="potion-lbl" style="color:#fca5a5;">HEALTH</span>
              </button>
              <button class="potion-bottle-btn ${uniquePotColor}" id="pot-unique" ${!canAct || !hero.hasAction || !uniquePotions.length ? 'disabled' : ''} title="${uniquePotMeta.name} (Ends Turn): ${uniquePotMeta.desc}">
                <span class="potion-qty">×${uniquePotions.length}</span>
                ${potionBottleSvg(uniquePotColor)}
                <span class="potion-lbl" style="color:${uniquePotTextCol};">${uniquePotLabel}</span>
              </button>
              <button class="potion-bottle-btn purple" id="pot-teleport" ${!canAct || !hero.hasAction || !teleportPotions.length ? 'disabled' : ''} title="Potion of Teleporting (Ends Turn): Escape combat to any corner Safe Zone">
                <span class="potion-qty">×${teleportPotions.length}</span>
                ${potionBottleSvg('purple')}
                <span class="potion-lbl" style="color:#d8b4fe;">TELEPORT</span>
              </button>
            </div>
          </div>

          ${duel.pvp
            ? buildDuelPlayerCardHtml(duel.right, canAct && duel.turnSide === 'right', duel.flashRight, true)
            : `<!-- MONSTER CARD -->
          <div class="duel-card ${duel.flashMonster}" style="border-color:${tierCol};">
            <div class="duel-card-top">
              <div class="duel-avatar" style="border-color:${tierCol}; background:${tierCol}28;">${monster.icon}</div>
              <div style="min-width:0; flex:1;">
                <div style="font-family:var(--font-display); font-size:18px; color:${tierCol};">${escapeHtml(monster.name)}</div>
                <div style="font-size:11.5px; color:var(--text-muted);">
                  <span class="badge" style="color:${tierCol}; border:1px solid ${tierCol}; margin-right:4px;">${monster.isBoss ? 'EVIL WIZARD' : `${monster.tier.toUpperCase()} TIER`}</span>
                  ${monster.type.toUpperCase()}
                </div>
                <div style="display:flex; gap:8px; margin-top:3px; font-size:11px;">
                  <span>AC <strong style="color:var(--blue);">${monAC}</strong></span>
                  <span>ATK <strong>+${monster.attack.atkBonus}</strong></span>
                </div>
              </div>
            </div>

            <div class="duel-hp-wrap">
              <div style="display:flex; justify-content:space-between; font-size:12px;">
                <strong>HP</strong>
                <strong style="color:${tierCol};">${monster.hp} / ${monster.maxHp}</strong>
              </div>
              <div class="duel-hp-bar">
                <div class="duel-hp-fill" style="width:${monHpPct}%; background:${tierCol};"></div>
              </div>
            </div>

            <div>
              <div style="font-size:10px; text-transform:uppercase; color:var(--gold); margin-bottom:3px;">Active Effects</div>
              <div class="duel-effects">${statusChipsHtml(monster)}</div>
            </div>

            <div>
              <div style="font-size:10px; text-transform:uppercase; color:var(--gold); margin-bottom:4px;">Monster Abilities</div>
              <div class="duel-ability-list">
                <div class="duel-ab-item"><strong>⚔ ${monster.attack.name}</strong> <span style="color:var(--text-muted);">— +${monster.attack.atkBonus} hit, ${monster.attack.dice} ${monster.attack.type}${monster.attack.inflict ? ` (inflicts ${monster.attack.inflict})` : ''}</span></div>
                ${monster.ranged ? `<div class="duel-ab-item"><strong>🏹 ${monster.ranged.name}</strong> <span style="color:var(--text-muted);">— Rng ${monster.ranged.range}, +${monster.ranged.atkBonus} hit, ${monster.ranged.dice} ${monster.ranged.type}${monster.ranged.inflict ? ` (inflicts ${monster.ranged.inflict})` : ''}</span></div>` : ''}
                ${monster.aoeSpell ? `<div class="duel-ab-item" style="border-color:${tierCol}88;"><strong>☄ ${monster.aoeSpell.name}</strong> ${monster.cooldowns?.aoeSpell > 0 ? `<span style="color:#f87171;">(CD ${monster.cooldowns.aoeSpell})</span>` : '<span style="color:#4ade80;">(READY)</span>'} <span style="color:var(--text-muted);">— DC ${monster.aoeSpell.dc}, ${monster.aoeSpell.dice} ${monster.aoeSpell.type}${monster.aoeSpell.inflict ? ` + ${monster.aoeSpell.inflict}` : ''}</span></div>` : ''}
              </div>
            </div>
          </div>`}
        </div>
      </div>
    `;

    if (duel.ended === 'win') {
      const ls = duel.lootSummary || { name: monster.name, gold: 0, items: [], itemEntries: [], autoLooted: true, isBoss: false };
      const wonGame = STATE.getState().screen === 'victory';
      const classSlots = ENGINE.getClassGearSlots(hero.classId);
      const rawEntries = Array.isArray(ls.itemEntries) && ls.itemEntries.length
        ? ls.itemEntries
        : (ls.items || []).map((nm) => {
            const match = Object.values(RULES.ITEMS).find((it) => it && it.name === nm);
            return { uid: null, id: match ? match.id : null, fallbackName: nm };
          });
      const canActEquip = !isOnline() || isMyTurn(hero);
      const cardsHtml = rawEntries.length
        ? `<div class="victory-loot-grid">${rawEntries.map((entry, idx) => {
            const d = entry.id ? RULES.ITEMS[entry.id] : null;
            if (!d) {
              return `<div class="victory-loot-card"><div class="victory-loot-name">${escapeHtml(entry.fallbackName || entry.id || 'Item')}</div><div class="victory-loot-desc">${ls.autoLooted ? 'Added to your pack.' : 'Dropped on the map tile.'}</div></div>`;
            }
            const isGear = ['weapon', 'armor', 'helmet', 'boots', 'ring', 'amulet', 'shield'].includes(d.slot);
            const fitsClass = isGear && classSlots.includes(d.slot) && ENGINE.canClassUseItem(hero.classId, d);
            const isEquipped = !!entry.equipped;
            const inInv = !!entry.uid && (hero.inventory || []).some((it) => it.uid === entry.uid);
            const canEquipNow = ls.autoLooted && fitsClass && !isEquipped && inInv && canActEquip;
            const curEq = fitsClass ? RULES.ITEMS[hero.equipment?.[d.slot]] : null;
            const allowedTxt = Array.isArray(d.allowedClasses)
              ? d.allowedClasses.map((c) => RULES.CLASSES[c]?.name || c).join(' / ')
              : d.allowedClass ? (RULES.CLASSES[d.allowedClass]?.name || d.allowedClass) : '';
            const statusTag = isEquipped
              ? `<span class="badge" style="color:#4ade80; border:1px solid #4ade80;">✓ Equipped</span>`
              : !ls.autoLooted
                ? `<span class="badge" style="color:#fde68a; border:1px solid rgba(250,204,21,0.5);">On Map Tile</span>`
                : isGear && !fitsClass
                  ? `<span class="badge" style="color:var(--text-muted); border:1px solid rgba(255,255,255,0.2);">${allowedTxt ? `For ${escapeHtml(allowedTxt)}` : 'Other Class'}</span>`
                  : d.slot === 'misc'
                    ? `<span class="badge" style="color:#fde68a; border:1px solid rgba(250,204,21,0.4);">Sell at Shop</span>`
                    : `<span class="badge" style="color:#93c5fd; border:1px solid rgba(147,197,253,0.4);">In Pack</span>`;
            const footerHtml = isEquipped
              ? `<span class="victory-loot-compare" style="color:#86efac;">Equipped in ${escapeHtml(slotLabel(d.slot))} slot!</span><button class="btn btn-sm" disabled>✓ Equipped</button>`
              : canEquipNow
                ? `<span class="victory-loot-compare">${curEq ? `Replaces: ${escapeHtml(curEq.name)}` : `Empty ${escapeHtml(slotLabel(d.slot))} slot`}</span><button class="btn btn-sm btn-success" data-loot-equip="${idx}">Equip</button>`
                : `<span class="victory-loot-compare">${ls.autoLooted ? 'Saved in your inventory.' : 'Move onto tile to collect.'}</span>${statusTag}`;
            return `<div class="victory-loot-card ${isEquipped ? 'equipped' : canEquipNow ? 'equippable' : ''}" style="border-color:${isEquipped ? '#4ade80' : canEquipNow ? 'rgba(74,222,128,0.55)' : `${rarityColor(d)}66`};">
              <div class="victory-loot-card-top">
                <div class="victory-loot-name" style="color:${rarityColor(d)};">${d.icon || '📦'} ${escapeHtml(d.name)}</div>
                <span class="sc-tag" style="color:${rarityColor(d)}; flex-shrink:0;">${escapeHtml(slotLabel(d.slot).toUpperCase())}</span>
              </div>
              <div class="victory-loot-desc">${escapeHtml(d.desc || '')}</div>
              <div class="victory-loot-footer">${footerHtml}</div>
            </div>`;
          }).join('')}</div>`
        : `<div class="victory-loot-empty">${ls.isBoss ? '👑 You slayed Malakor the Evil Wizard and claimed victory!' : 'No items dropped from this battle.'}</div>`;

      root.innerHTML = `
        <div class="victory-loot-modal">
          <div class="victory-loot-header">
            <div class="victory-loot-title">🏆 VICTORY — ${escapeHtml(monster.name)} Defeated!</div>
            <div class="victory-loot-sub">${ls.isBoss ? 'The dungeon bows before its champion!' : ls.isPvp ? 'PvP spoils taken directly into your inventory!' : ls.autoLooted ? 'Loot collected directly into your inventory!' : 'Ranged kill — loot dropped on the battlefield tile!'}</div>
            <div class="victory-loot-gold">🪙 +${ls.gold || 0} Gold</div>
          </div>
          ${cardsHtml}
          <div class="victory-loot-actions">
            <button class="btn btn-primary" id="duel-finish-win">${wonGame ? '👑 View Winner Leaderboard →' : duel.isAmbush ? 'Continue →' : 'End Turn →'}</button>
          </div>
        </div>
      `;

      root.querySelectorAll('[data-loot-equip]').forEach((btn) => btn.addEventListener('click', () => {
        const entry = rawEntries[Number(btn.dataset.lootEquip)];
        if (!entry || !entry.uid || !entry.id) return;
        const idx = (hero.inventory || []).findIndex((i) => i.uid === entry.uid);
        if (idx < 0) return;
        const candidate = RULES.ITEMS[hero.inventory[idx].id];
        if (!candidate || !classSlots.includes(candidate.slot) || !ENGINE.canClassUseItem(hero.classId, candidate)) {
          AUDIO.miss();
          return;
        }
        const oldId = hero.equipment[candidate.slot];
        hero.equipment[candidate.slot] = candidate.id;
        hero.inventory.splice(idx, 1);
        let returnedEntry = null;
        if (oldId) {
          returnedEntry = { uid: STATE.uid('itm'), id: oldId };
          hero.inventory.push(returnedEntry);
        }
        for (const other of rawEntries) {
          if (other !== entry && other.id && RULES.ITEMS[other.id]?.slot === candidate.slot) {
            if (other.equipped && returnedEntry && other.id === oldId) other.uid = returnedEntry.uid;
            other.equipped = false;
          }
        }
        entry.equipped = true;
        ENGINE.recalcDerivedPools(hero);
        AUDIO.loot();
        STATE.addLog(`${hero.name} equips ${candidate.name} (${slotLabel(candidate.slot)}) from battle loot!`, 'loot');
        refreshAllUI();
        renderDuel();
        if (isOnline()) broadcastOnlineNow();
      }));

      $('duel-finish-win').addEventListener('click', () => {
        const wasWonGame = STATE.getState().screen === 'victory';
        const wasAmbush = duel.isAmbush;
        duel = null;
        isBusy = false;
        $('duel-overlay').classList.add('hidden');
        if (wasWonGame) { showVictoryScreen(); if (isOnline()) broadcastOnlineNow(); }
        else if (wasAmbush) {
          refreshAllUI();
          if (isOnline()) broadcastOnlineNow();
          const cur = STATE.getActiveUnit();
          if (cur && cur.team === 'player') {
            renderer.centerOnTile(cur.x, cur.y);
            if (cur.needsRespawn) openRespawnModal(cur);
            else showPassBanner(cur);
          }
        } else handleEndTurn();
      });
      return;
    }
    if (duel.ended === 'retreat') {
      $('duel-finish-retreat').addEventListener('click', () => {
        duel = null;
        $('duel-overlay').classList.add('hidden');
        refreshAllUI();
      });
      return;
    }
    if (duel.ended === 'loss') {
      $('duel-finish-loss').addEventListener('click', () => {
        const deadHero = duel.hero;
        const wasAmbush = duel.isAmbush;
        duel = null;
        $('duel-overlay').classList.add('hidden');
        refreshAllUI();
        openRespawnModalAfterDuel(deadHero, wasAmbush);
      });
      return;
    }

    const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
    bind('da-weapon', performDuelWeaponAttack);
    bind('da-swap', () => {
      const tmp = hero.equipment.weapon;
      hero.equipment.weapon = hero.equipment.secondary;
      hero.equipment.secondary = tmp;
      AUDIO.click();
      duelLog(`${hero.name} switches to ${RULES.ITEMS[hero.equipment.weapon].name}.`, 'sys');
      renderDuel();
    });
    bind('pot-red', () => canAct && hpPotions.length && performDuelConsumable(hpPotions[0].uid));
    bind('pot-unique', () => canAct && uniquePotions.length && performDuelConsumable(uniquePotions[0].uid));
    bind('pot-teleport', () => canAct && teleportPotions.length && performDuelConsumable(teleportPotions[0].uid));

    root.querySelectorAll('[data-da-ab]').forEach((b) => b.addEventListener('click', () => canAct && performDuelAbility(b.dataset.daAb, false, null)));
    root.querySelectorAll('[data-da-item]').forEach((b) => b.addEventListener('click', () => canAct && performDuelConsumable(b.dataset.daItem)));
  }

  function afterPlayerDuelAction() {
    if (!duel || checkDuelOutcome()) return;
    renderDuel();
    refreshAllUI();
    if (!duel.hero.hasAction) {
      if (ENGINE.hasStatus(duel.hero, 'silenced')) ENGINE.removeStatus(duel.hero, 'silenced');
      // All characters recover +2 resource points at the end of their turn during battle!
      const rGain = ENGINE.restoreActiveResource(duel.hero, 2);
      if (rGain.amount > 0) duelLog(`✨ ${duel.hero.name} recovers +${rGain.amount} ${rGain.label}!`, 'spell');
      if (duel.pvp) {
        const st = STATE.getState();
        // Let active player's living wolves bite the opponent before passing turn
        if (duel.hero.wolves?.length && duel.monster.hp > 0) {
          for (let wi = 0; wi < duel.hero.wolves.length; wi++) {
            if (duel.monster.hp <= 0) break;
            const wf = duel.hero.wolves[wi];
            if (wf.isSprite) continue;
            if (wf.accuracy !== undefined && wf.accuracy < 100) {
              const accRoll = DICE.randInt(1, 100);
              if (accRoll > wf.accuracy) {
                duelLog(`${wf.icon || '🐺'} ${duel.hero.name}’s ${wf.name}${duel.hero.wolves.length > 1 ? ` ${wi + 1}` : ''} misses ${duel.monster.name}! (${accRoll}/100 > ${wf.accuracy}%)`, 'miss');
                continue;
              }
            }
            const wDmg = wf.dynamicBaseDmg ? ENGINE.getBaseWeaponDamage(duel.hero) : wf.dmg;
            const dealt = ENGINE.applyDamage(st, duel.monster, wDmg, duel.hero);
            duelLog(`${wf.icon || '🐺'} ${duel.hero.name}’s ${wf.name}${duel.hero.wolves.length > 1 ? ` ${wi + 1}` : ''} ${wf.isDemon ? 'strikes' : 'bites'} ${duel.monster.name} for ${dealt} dmg!`, 'hit');
          }
          if (checkDuelOutcome()) return;
        }
        duel.busy = true;
        renderDuel();
        setTimeout(() => {
          if (!duel || duel.ended) return;
          // Swap active player & target player!
          const advancePvpTurn = (skipDepth = 0) => {
            if (!duel || duel.ended || skipDepth > 2) { if (duel) { duel.busy = false; renderDuel(); } return; }
            duel.turnSide = duel.turnSide === 'left' ? 'right' : 'left';
            const prevHero = duel.hero;
            duel.hero = duel.monster;
            duel.monster = prevHero;
            if (duel.turnSide === 'left') duel.round += 1;

            const wasFrozen = ENGINE.hasStatus(duel.hero, 'frozen');
            const wasStunned = ENGINE.hasStatus(duel.hero, 'stunned');
            tickUnitStatusesInDuel(duel.hero, 'hero');
            if (checkDuelOutcome()) return;

            if (Array.isArray(duel.hero.wolves) && duel.hero.wolves.some((c) => c.isSprite) && duel.monster.hp > 0) {
          const remaining = [];
          for (const c of duel.hero.wolves) {
            if (c.isSprite) {
              if (c.justSpawned) { c.justSpawned = false; remaining.push(c); }
              else {
                const expDmg = Math.max(1, Math.round(ENGINE.getBaseWeaponDamage(duel.hero) * (ENGINE.getSetBonus(duel.hero).mult || 1) * 2));
                const dealt = ENGINE.applyDamage(STATE.getState(), duel.monster, expDmg, duel.hero, { isMagic: true, noDouble: true });
                AUDIO.crit();
                duelLog(`✨ ${duel.hero.name}’s Sprite survived and EXPLODES for ${dealt} dmg (200% scaled Bolt)!`, 'crit');
                duelFlash('monster', 'flash-hit');
              }
            } else remaining.push(c);
          }
          duel.hero.wolves = remaining;
          if (checkDuelOutcome()) return;
        }
        if (wasStunned) {
              ENGINE.removeStatus(duel.hero, 'stunned');
              duelLog(`💫 ${duel.hero.name} is STUNNED and skips their turn!`, 'spell');
              advancePvpTurn(skipDepth + 1);
              return;
            }
            if (wasFrozen) {
              ENGINE.removeStatus(duel.hero, 'frozen');
              duelLog(`❄ ${duel.hero.name} is FROZEN and skips their turn!`, 'spell');
              advancePvpTurn(skipDepth + 1);
              return;
            }

            duel.hero.hasAction = true;
            duel.hero.hasBonusAction = true;
            duel.hero.usedQuickJabThisTurn = false;
            duel.hero.quickJabUsesThisTurn = 0;
            duel.hero.usedDeathdealerStunThisTurn = false;
            duel.busy = false;
            duelLog(`— ${duel.hero.name}’s Turn (Duel Rnd ${duel.round}) —`, 'sys');
            renderDuel();
            refreshAllUI();
            if (isOnline()) broadcastOnlineNow();
          };
          try { advancePvpTurn(0); }
          catch (err) {
            console.error('[PvP turn]', err);
            if (duel && !duel.ended) {
              duel.hero.hasAction = true;
              duel.hero.hasBonusAction = true;
              duel.busy = false;
              duelLog('⚠ Recovered from PvP turn error — continue fighting!', 'sys');
              renderDuel();
            }
          }
        }, 420);
      } else {
        // Monster counterattack happens automatically as soon as the player finishes their Action!
        duel.busy = true;
        renderDuel();
        setTimeout(() => {
          try { runDuelMonsterTurn(); }
          catch (err) {
            console.error('[Duel monster turn]', err);
            if (duel && !duel.ended) {
              duel.hero.hasAction = true;
              duel.hero.hasBonusAction = true;
              duel.busy = false;
              duelLog('⚠ Recovered from turn error — continue fighting!', 'sys');
              renderDuel();
            }
          }
        }, 520);
      }
    }
  }

  function performDuelWeaponAttack() {
    if (!duel || duel.ended || !duel.hero.hasAction) return;
    const st = STATE.getState();
    const { hero, monster } = duel;
    hero.hasAction = false;
    const res = ENGINE.resolveAttack(st, hero, monster);
    if (res.hit) {
      AUDIO[res.crit ? 'crit' : 'hit']();
      duelLog(`${res.crit ? 'CRITICAL! ' : ''}${hero.name} hits with ${res.label} for ${res.damage} dmg!`, res.crit ? 'crit' : 'hit', res.detail);
      duelFlash('monster', 'flash-hit');
    } else {
      AUDIO.miss();
      duelLog(`${hero.name} misses with ${res.label}!`, 'miss', res.detail);
    }

    // The Reckoning / Divine Encouragement: base attacks restore Spirit
    const sprGain = ENGINE.getEquipBonus(hero, 'restoreSpiritOnAttack') + ENGINE.getEquipBonus(hero, 'restoreSpiritOnBaseAttack');
    if (sprGain > 0 && hero.usesSpirit) {
      const gained = ENGINE.restoreSpirit(hero, sprGain);
      if (gained > 0) duelLog(`✨ Restores +${gained} Spirit!`, 'spell');
    }
    // Divinity: base attacks restore 5 HP
    const healGain = ENGINE.getEquipBonus(hero, 'healOnBaseAttack');
    if (healGain > 0) {
      const healed = ENGINE.applyHealing(hero, healGain);
      if (healed > 0) duelLog(`✨ Divinity restores +${healed} HP!`, 'heal');
    }
    // Atonement: each attack drains 7 resource points
    const drainAmt = ENGINE.getEquipBonus(hero, 'drainResourceOnAttack');
    if (drainAmt > 0 && monster.team === 'player') {
      const dr = ENGINE.drainUnitResource(monster, drainAmt);
      if (dr.drained > 0) duelLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${monster.name}!`, 'spell');
    }

    // Swordbreaker Helm: every base attack rolls d6; 3-6 = headbutt for 5 dmg!
    if (monster.hp > 0 && ENGINE.hasEquipFlag(hero, 'headbuttOn36')) {
      const hb = DICE.rollDice('1d6').total;
      if (hb >= 3) {
        const hd = ENGINE.applyDamage(st, monster, 5, hero);
        AUDIO.hit();
        duelLog(`👑 Swordbreaker Helm (d6=${hb})! ${hero.name} HEADBUTTS ${monster.name} for ${hd} dmg!`, 'crit');
        duelFlash('monster', 'flash-hit');
      } else {
        duelLog(`👑 Swordbreaker Helm (d6=${hb}): headbutt missed.`, 'miss');
      }
    }

    triggerRogueWeaponProcs(hero, monster, true, true, true);
    afterPlayerDuelAction();
  }

  async function performDuelAbility(abId, fromScroll = false, scrollUid = null) {
    if (!duel || duel.ended) return;
    const st = STATE.getState();
    const { hero, monster } = duel;
    const ab = ENGINE.resolveAbilityForHero(hero, abId);
    if (!ab) return;

    if (ab.kind === 'restore_magic_armor') {
      const mCost = ENGINE.getAbilityCost(hero, ab.manaCost || 0);
      if (mCost > 0 && !ENGINE.hasMana(hero, mCost)) {
        AUDIO.miss();
        duelLog(`Not enough Mana for Restore Magic Armor (need ${mCost}, have ${hero.mana || 0}).`, 'miss');
        renderDuel();
        return;
      }
      if (mCost > 0) ENGINE.spendMana(hero, mCost);
      hero.hasAction = false;
      hero.cooldowns = hero.cooldowns || {};
      hero.cooldowns[ab.id] = 3; // 2-turn cooldown
      hero.maxMagicArmor = ENGINE.getWizardMaxMagicArmor(hero);
      hero.magicArmor = hero.maxMagicArmor;
      AUDIO.spell();
      duelLog(`🛡 ${hero.name} restores Magic Armor to ${hero.magicArmor}/${hero.maxMagicArmor} (${mCost} MP)!`, 'spell');
      duelFlash('hero', 'flash-heal');
      afterPlayerDuelAction();
      return;
    }
    if (ab.kind === 'rogue_dodge_buff') {
      const dCost = ENGINE.getAbilityCost(hero, ab.dexCost || 0);
      if (dCost > 0 && !ENGINE.hasDex(hero, dCost)) {
        AUDIO.miss();
        duelLog(`Not enough Dexterity for Dodge (need ${dCost}, have ${hero.dex || 0}).`, 'miss');
        renderDuel();
        return;
      }
      if (dCost > 0) ENGINE.spendDex(hero, dCost);
      hero.hasAction = false;
      hero.cooldowns = hero.cooldowns || {};
      hero.cooldowns[ab.id] = 3; // 2-turn cooldown
      ENGINE.addStatus(hero, 'rogue_dodge', 2, { charges: 2 });
      AUDIO.spell();
      duelLog(`💨 ${hero.name} activates Dodge (${dCost} DEX) — 70% chance to dodge the next 2 attacks!`, 'spell');
      duelFlash('hero', 'flash-heal');
      afterPlayerDuelAction();
      return;
    }
    if (ab.kind === 'portal_escape') {
      const pCost = ab.manaCostHalfMax ? Math.ceil((hero.maxMana || 10) / 2) : ENGINE.getAbilityCost(hero, ab.manaCost || 0);
      if (pCost > 0 && !ENGINE.hasMana(hero, pCost)) {
        AUDIO.miss();
        duelLog(`Not enough Mana for Summon Portal (need ${pCost}, have ${hero.mana || 0}).`, 'miss');
        renderDuel();
        return;
      }
      openPortalModal(hero, true, pCost);
      return;
    }

    if (fromScroll && scrollUid) hero.inventory = hero.inventory.filter((i) => i.uid !== scrollUid);
    const corCost = ENGINE.getAbilityCost(hero, ab.corruptionCost || 0);
    if (corCost > 0) {
      if (!ENGINE.hasCorruption(hero, corCost)) {
        AUDIO.miss();
        duelLog(`Not enough Corruption for ${ab.name} (need ${corCost}, have ${hero.corruption || 0}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendCorruption(hero, corCost);
    }
    const focCost = ab.focusCostAllMax ? (ENGINE.hasEquipFlag(hero, 'wolfUsesAvailableFocus') ? Math.max(1, hero.focus || 0) : (hero.maxFocus || 10)) : ENGINE.getAbilityCost(hero, ab.focusCost || 0);
    if (focCost > 0) {
      if (!ENGINE.hasFocus(hero, focCost)) {
        AUDIO.miss();
        duelLog(`Not enough Focus for ${ab.name} (need ${focCost}, have ${hero.focus || 0}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendFocus(hero, focCost);
    }
    const dexCost = ENGINE.getAbilityCost(hero, ab.dexCost || 0);
    if (dexCost > 0) {
      if (!ENGINE.hasDex(hero, dexCost)) {
        AUDIO.miss();
        duelLog(`Not enough Dexterity for ${ab.name} (need ${dexCost}, have ${hero.dex || 0}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendDex(hero, dexCost);
    }
    const manaCost = ENGINE.getAbilityCost(hero, ab.manaCost || 0);
    if (manaCost > 0) {
      if (!ENGINE.hasMana(hero, manaCost)) {
        AUDIO.miss();
        duelLog(`Not enough Mana for ${ab.name} (need ${manaCost}, have ${hero.mana || 0}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendMana(hero, manaCost);
    }
    const exRem = ENGINE.hasEquipFlag(hero, 'exorciseRemaining');
    const spiritBeforeSpend = hero.spirit || 0;
    const sprCost = ab.spiritCostAll ? (exRem ? Math.max(1, spiritBeforeSpend) : (hero.maxSpirit || 10)) : ENGINE.getAbilityCost(hero, ab.spiritCost || 0);
    if (sprCost > 0) {
      if (!ENGINE.hasSpirit(hero, sprCost)) {
        AUDIO.miss();
        duelLog(`Not enough Spirit for ${ab.name} (need ${sprCost}, have ${spiritBeforeSpend}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendSpirit(hero, sprCost);
    }
    const stmCost = ENGINE.getAbilityCost(hero, ab.staminaCost || 0);
    if (stmCost > 0) {
      if (!ENGINE.hasStamina(hero, stmCost)) {
        AUDIO.miss();
        duelLog(`Not enough Stamina for ${ab.name} (need ${stmCost}, have ${hero.stamina || 0}).`, 'miss');
        renderDuel();
        return;
      }
      ENGINE.spendStamina(hero, stmCost);
    }
    if (ab.actionType === 'action') hero.hasAction = false;
    else if (ab.actionType === 'bonus') hero.hasBonusAction = false;
    if (ab.slotLevel > 0 && !fromScroll) ENGINE.spendSpellSlot(hero, ab.slotLevel);
    const isBasicAtk = ['wizard_bolt', 'shadow_bolt', 'bleed_chain', 'necro_shadowbolt', 'hunter_fire_bow'].includes(ab.kind);
    hero.cooldowns = hero.cooldowns || {};
    const hvNoCd = ab.kind === 'spirit_smite' && ENGINE.hasEquipFlag(hero, 'holyVengeance') && hero.hp < hero.maxHp / 2;
    const qjTwice = ab.kind === 'quick_jab_attack' && ENGINE.hasEquipFlag(hero, 'quickJabTwicePerTurn');
    const qjNextCount = qjTwice ? ((hero.quickJabUsesThisTurn || 0) + 1) : 1;
    if (hvNoCd || (qjTwice && qjNextCount < 2)) delete hero.cooldowns[ab.id];
    else if (ab.kind === 'hunter_focused_shot' && ENGINE.hasEquipFlag(hero, 'focusedShotCooldown1')) hero.cooldowns[ab.id] = 2; // 1-turn cooldown
    else if (ab.cooldown) hero.cooldowns[ab.id] = ab.cooldown + 1;
    else if (!isBasicAtk) hero.cooldowns[ab.id] = 3; // 2-turn cooldown

    const spellMod = DICE.abilityMod(hero.stats[RULES.CLASSES[hero.classId]?.spellAbility || 'INT']);
    const scaledDice = (hero.level >= 5 && ab.scaleAt5) ? ab.scaleAt5 : ab.dice;

    const sb = ENGINE.getSetBonus(hero);
    const sbTag = sb.label ? ` (${sb.label})` : '';
    if (ab.kind === 'malice_attack') {
      const rPct = ENGINE.hasEquipFlag(hero, 'maliceFullReflect') ? 1.0 : 0.5;
      const dealt = ENGINE.applyDamage(st, monster, ab.flatDmg * sb.mult, hero, { isMagic: true });
      if (monster.hp > 0) ENGINE.addStatus(monster, 'malice', 1, { charges: 1, reflectPct: rPct });
      AUDIO.spell();
      duelLog(`👁 ${hero.name} casts Malice (${corCost} COR) — ${dealt} dmg${sbTag}! ${monster.name} will deal ${Math.round(rPct * 100)}% of its next attack to itself!`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'discourage_debuff') {
      const enhD = ENGINE.hasEquipFlag(hero, 'enhancedDiscourage');
      const dPct = enhD ? 0.25 : 0.5;
      let dTxt = '';
      if (enhD) {
        const dDealt = ENGINE.applyDamage(st, monster, 3 * sb.mult, hero, { isMagic: true });
        dTxt = `${dDealt} dmg${sbTag} & `;
      }
      if (monster.hp > 0) ENGINE.addStatus(monster, 'discouraged', 2, { pct: dPct });
      AUDIO.spell();
      duelLog(`🕯 ${hero.name} casts Discourage (${corCost} COR)! ${dTxt}${monster.name} deals ${Math.round(dPct * 100)}% dmg for the next 2 turns.`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'quick_jab_attack') {
      const w = ENGINE.getWeapon(hero);
      const baseDmg = (w.flatDamage !== undefined ? ENGINE.getBaseWeaponDamage(hero, w) : DICE.rollDice(w.damage).total) * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, baseDmg, hero);
      const d6 = DICE.rollDice('1d6').total;
      hero.quickJabUsesThisTurn = (hero.quickJabUsesThisTurn || 0) + 1;
      hero.usedQuickJabThisTurn = hero.quickJabUsesThisTurn >= (ENGINE.hasEquipFlag(hero, 'quickJabTwicePerTurn') ? 2 : 1);
      if (d6 >= 4) hero.hasAction = true; // FREE ATTACK on 4–6!
      AUDIO[d6 >= 4 ? 'crit' : 'hit']();
      duelLog(`⚡ ${hero.name} uses Quick Jab (${dexCost} DEX) — ${dealt} dmg${sbTag}! Rolled d6 = ${d6}${d6 >= 4 ? ' → FREE ATTACK! Go again!' : '.'}`, d6 >= 4 ? 'crit' : 'hit');
      showDiceToast(d6, d6 >= 4 ? 'FREE ATTACK!' : 'Quick Jab', `d6 = ${d6}${d6 >= 4 ? ' (4–6!)' : ' (need 4–6)'}`, d6 >= 4 ? 'crit' : 'normal');
      duelFlash('monster', 'flash-hit');
      triggerRogueWeaponProcs(hero, monster, false, true, true);
    } else if (ab.kind === 'cripple_debuff') {
      const enhCrip = ENGINE.hasEquipFlag(hero, 'enhancedCripple');
      const cChg = enhCrip ? 3 : 2;
      const cPct = enhCrip ? 0.25 : 0.5;
      ENGINE.addStatus(monster, 'crippled', cChg, { charges: cChg, pct: cPct });
      AUDIO.spell();
      duelLog(`🩹 ${hero.name} uses Cripple (${dexCost} DEX)! ${monster.name}’s next ${cChg} attacks deal ${enhCrip ? '25% dmg (Serrated Blade!)' : '½ dmg (rounded up)'}.`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'flurry_3d6') {
      const fullF = ENGINE.hasEquipFlag(hero, 'fullBladeFlurry');
      const r1 = DICE.rollDice('1d6').total;
      const r2 = DICE.rollDice('1d6').total;
      const r3 = DICE.rollDice('1d6').total;
      const d1 = fullF ? r1 : Math.max(1, Math.floor(r1 / 2));
      const d2 = fullF ? r2 : Math.max(1, Math.floor(r2 / 2));
      const d3 = fullF ? r3 : Math.max(1, Math.floor(r3 / 2));
      const total = (d1 + d2 + d3) * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, total, hero);
      AUDIO.crit();
      duelLog(`🌪 ${hero.name} unleashes Blade Flurry (${dexCost} DEX${fullF ? ', Cloak of Fury!' : ''})! Rolled [${r1}→${d1}]+[${r2}→${d2}]+[${r3}→${d3}]${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${total} dmg → ${monster.name} takes ${dealt}${sbTag}!`, 'crit');
      showDiceToast(total, fullF ? 'Blade Flurry (3× FULL d6!)' : 'Blade Flurry (3× d6÷2)', `[${r1}→${d1}]+[${r2}→${d2}]+[${r3}→${d3}]${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${total} dmg!`, 'crit');
      duelFlash('monster', 'flash-hit');
      triggerRogueWeaponProcs(hero, monster, false, true, true);
    } else if (ab.kind === 'bleed_chain') {
      const dealt = ENGINE.applyDamage(st, monster, 1, hero, { isMagic: true });
      let r = null;
      let stacked = false;
      if (monster.hp > 0) {
        r = DICE.rollDice('1d6').total;
        if (r >= 5) {
          monster.bleedStacks = monster.bleedStacks || [];
          monster.bleedStacks.push({ dmg: 1, turns: 2 });
          stacked = true;
        }
      }
      const stackCount = (monster.bleedStacks || []).length;
      const corGain = ENGINE.getEquipBonus(hero, 'bleedRestoresCor');
      if (corGain > 0 && hero.usesCorruption) {
        const beforeC = hero.corruption || 0;
        hero.corruption = Math.min(hero.maxCorruption, beforeC + corGain);
        const gainedC = hero.corruption - beforeC;
        if (gainedC > 0) duelLog(`😈 Demon's Curse restores +${gainedC} Corruption!`, 'spell');
      }
      if (dealt > 0 && ENGINE.hasEquipFlag(hero, 'bleedHealsCaster')) {
        const healed = ENGINE.applyHealing(hero, dealt);
        if (healed > 0) duelLog(`💜 Soulsteal heals ${hero.name} for +${healed} HP!`, 'heal');
      }
      AUDIO[stacked ? 'crit' : 'spell']();
      duelLog(`🩸 ${hero.name} casts Bleed for ${dealt} dmg${r ? ` (d6=${r}${stacked ? ` → +1 Bleed/t for 2t • ${stackCount} stack${stackCount === 1 ? '' : 's'}!` : ''})` : ''}!`, stacked ? 'crit' : 'spell');
      showDiceToast(r ?? dealt, stacked ? 'Bleed! (+1 Stack)' : 'Bleed', r ? `1 dmg • d6=${r}${stacked ? ` → +1 bleed/t × 2t` : ''}` : `${dealt} dmg`, stacked ? 'crit' : 'normal');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'necro_shadowbolt') {
      const dealt = ENGINE.applyDamage(st, monster, (ab.flatDmg || 10) * sb.mult, hero, { isMagic: true });
      AUDIO.crit();
      duelLog(`🌑 ${hero.name} casts Shadowbolt (${corCost} COR) for ${dealt} dmg${sbTag}!`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'wizard_bolt') {
      const boltDmg = ENGINE.getBaseWeaponDamage(hero) * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, boltDmg, hero, { isMagic: true });
      AUDIO.spell();
      duelLog(`✦ ${hero.name} casts Bolt for ${dealt} dmg${sbTag}!`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'shadow_bolt') {
      const sDmg = ENGINE.getBaseWeaponDamage(hero) * 2 * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, sDmg, hero, { isMagic: true });
      AUDIO.crit();
      duelLog(`🌑 ${hero.name} casts Shadow Bolt (${manaCost} MP) for ${dealt} dmg (2× Bolt)${sbTag}!`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'mindscorch') {
      const dr = ENGINE.drainUnitResource(monster, Infinity);
      AUDIO.crit();
      duelLog(`🧠 ${hero.name} casts Mindscorch${dr.drained > 0 ? ` — drained ALL ${dr.drained} ${dr.label} from ${monster.name}!` : ` on ${monster.name} (no resource bar to drain).`}`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'flat_fixed_attack') {
      const dealt = ENGINE.applyDamage(st, monster, ab.flatDmg * sb.mult, hero, { isMagic: true });
      AUDIO.spell();
      duelLog(`✦ ${hero.name} casts ${ab.name} for ${dealt} dmg${sbTag}!`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'burn_attack') {
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, monster, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && monster.hp > 0) ENGINE.addStatus(monster, 'burning', ab.burnTurns, { dmgPerTurn: ab.burnDmg });
      AUDIO.spell();
      duelLog(`🔥 ${hero.name} casts ${ab.name} (${manaCost} MP) — ${dealt} dmg${spBonus ? ` (+${spBonus} staff)` : ''}${sbTag} + ${ab.burnDmg}/turn burn for ${ab.burnTurns} turns!`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'freeze_attack') {
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, monster, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && monster.hp > 0) ENGINE.addStatus(monster, 'frozen', ab.freezeTurns || 1);
      AUDIO.crit();
      duelLog(`❄ ${hero.name} casts ${ab.name} (${manaCost} MP) — ${dealt} dmg${spBonus ? ` (+${spBonus} staff)` : ''}${sbTag}! ${monster.name} is FROZEN and skips their next turn!`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'blind_attack') {
      const spBonus = ENGINE.getEquipBonus(hero, 'bonusSpellDmg');
      const dealt = ENGINE.applyDamage(st, monster, (ab.flatDmg + spBonus) * sb.mult, hero, { isMagic: true });
      if (dealt > 0 && monster.hp > 0) ENGINE.addStatus(monster, 'blinded', ab.blindTurns || 1);
      AUDIO.crit();
      duelLog(`⚡ ${hero.name} casts ${ab.name} (${manaCost} MP) — ${dealt} dmg${spBonus ? ` (+${spBonus} staff)` : ''}${sbTag}! ${monster.name} is BLINDED (1t, -50% accuracy)!`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'hunter_fire_bow') {
      const w = ENGINE.getWeapon(hero);
      const baseDmg = ENGINE.getBaseWeaponDamage(hero, w);
      const tigerBonus = ENGINE.getEquipBonus(hero, 'bonusBowAndFocusedDmg');
      const hadTrack = ENGINE.hasStatus(hero, 'tracking_shot');
      let shotDmg = baseDmg;
      let trackTag = '';
      if (hadTrack) {
        ENGINE.removeStatus(hero, 'tracking_shot');
        if (w.trueshotTrackingDmg) {
          shotDmg = w.trueshotTrackingDmg;
          trackTag = ' — TRUESHOT + TRACKING = 30!';
        } else {
          const extra = Math.ceil(baseDmg / 2);
          shotDmg = baseDmg + extra;
          trackTag = ` — Tracking Shot (${baseDmg} + ${extra})!`;
        }
      }
      let marksTag = '';
      if (w.d6PctBonusOnBase) {
        const mr = DICE.rollDice('1d6').total;
        shotDmg = Math.round(shotDmg * (1 + mr * 0.1));
        marksTag = ` [Marksman d6=${mr} → +${mr * 10}%]`;
        showDiceToast(mr, "Marksman's Bow!", `d6=${mr} → +${mr * 10}% dmg!`, mr >= 4 ? 'crit' : 'normal');
      }
      const dealt = ENGINE.applyDamage(st, monster, Math.round((shotDmg + tigerBonus) * sb.mult), hero);
      let burnTag = '';
      if (dealt > 0 && w.burnPctOfBase && monster.hp > 0) {
        const bAmt = Math.max(1, Math.ceil(baseDmg * w.burnPctOfBase));
        const bTurns = w.burnTurns || 3;
        ENGINE.addStatus(monster, 'burning', bTurns, { dmgPerTurn: bAmt });
        burnTag = ` + ${bAmt} Burn/t × ${bTurns}t`;
      }
      AUDIO[hadTrack ? 'crit' : 'hit']();
      duelLog(`🏹 ${hero.name} fires ${w.name}${trackTag}${marksTag} for ${dealt} dmg${tigerBonus ? ` (+${tigerBonus} Tiger Paws)` : ''}${burnTag}${sbTag}!`, hadTrack ? 'crit' : 'hit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'hunter_focused_shot') {
      const w = ENGINE.getWeapon(hero);
      const baseDmg = ENGINE.getBaseWeaponDamage(hero, w);
      const tigerBonus = ENGINE.getEquipBonus(hero, 'bonusBowAndFocusedDmg');
      const fullD6 = ENGINE.hasEquipFlag(hero, 'focusedShotFullD6');
      const r = DICE.rollDice('1d6').total;
      const bonus = fullD6 ? r : Math.floor(r / 2);
      const total = Math.round((baseDmg + bonus + tigerBonus) * sb.mult);
      const dealt = ENGINE.applyDamage(st, monster, total, hero);
      AUDIO.crit();
      duelLog(`🎯 ${hero.name} fires Focused Shot (${focCost} FOC) — d6=${r} (+${bonus}${fullD6 ? " Cheetah's Cloak" : ' rounded down'}) + ${baseDmg} bow${tigerBonus ? ` +${tigerBonus} Tiger Paws` : ''} = ${dealt} dmg${sbTag}!`, 'crit', `d6=${r}`);
      showDiceToast(r, 'Focused Shot!', `d6=${r} → +${bonus} dmg | Total ${total}`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'hunter_tracking_shot') {
      ENGINE.addStatus(hero, 'tracking_shot', 5);
      const gloveDmg = ENGINE.getEquipBonus(hero, 'trackingShotDmg');
      if (gloveDmg > 0) {
        const dealt = ENGINE.applyDamage(st, monster, gloveDmg * sb.mult, hero);
        AUDIO.crit();
        duelLog(`🐯 ${hero.name} uses Tracking Shot (${dealt} dmg${sbTag})! Next Fire Bow deals bonus dmg!`, 'crit');
        duelFlash('monster', 'flash-hit');
      } else {
        AUDIO.spell();
        duelLog(`👁 ${hero.name} uses Tracking Shot! Next Fire Bow deals base + ½ base dmg (rounded up)!`, 'spell');
        duelFlash('hero', 'flash-heal');
      }
    } else if (ab.kind === 'hunter_summon_wolf') {
      const tier = ENGINE.getHunterWolfTier(hero);
      const isBear = !!ab.isBear || ENGINE.hasEquipFlag(hero, 'summonBear');
      const mult = isBear ? 1.5 : 1;
      let count = 1;
      let wolfHp = Math.ceil(tier.hp * mult);
      let wolfDmg = Math.ceil(tier.dmg * mult);
      let rollTag = '';
      if (ENGINE.hasEquipFlag(hero, 'doubleWolfOn56')) {
        const d6 = DICE.rollDice('1d6').total;
        rollTag = ` (Beastmaster d6=${d6}${d6 >= 5 ? ' → DOUBLE!' : ''})`;
        if (d6 >= 5) { count = 2; wolfHp = 15; wolfDmg = 3; }
        showDiceToast(d6, d6 >= 5 ? 'DOUBLE WOLVES!' : 'Summon Wolf', d6 >= 5 ? '2 Wolves × 15 HP!' : `1 Wolf × ${wolfHp} HP`, d6 >= 5 ? 'crit' : 'normal');
      }
      if (ENGINE.hasEquipFlag(hero, 'wolfUsesAvailableFocus')) {
        const pct = Math.min(1, focCost / Math.max(1, hero.maxFocus || 10));
        wolfHp = Math.max(1, Math.round(wolfHp * pct));
        rollTag += ` (Wolf Paws: ${Math.round(pct * 100)}% Focus)`;
      }
      const cName = isBear ? 'Bear' : 'Wolf';
      const cIcon = isBear ? '🐻' : '🐺';
      hero.wolves = Array.from({ length: count }, () => ({ name: cName, icon: cIcon, hp: wolfHp, maxHp: wolfHp, dmg: wolfDmg, accuracy: 70 }));
      AUDIO.spell();
      duelLog(`${cIcon} ${hero.name} spends ${focCost} Focus to summon ${count === 2 ? `2 ${cName}s (${wolfHp} HP, ${wolfDmg} dmg/t, 70% acc each)` : `1 ${cName} (${wolfHp} HP, ${wolfDmg} dmg/t, 70% acc)`}${rollTag}!`, 'crit');
      duelFlash('hero', 'flash-heal');
    } else if (ab.kind === 'spirit_smite') {
      const dmg = Math.ceil(spiritBeforeSpend / 3) * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, dmg, hero, { isMagic: true });
      const sprGain = ENGINE.getEquipBonus(hero, 'restoreSpiritOnAttack');
      if (sprGain > 0 && hero.usesSpirit) {
        const gained = ENGINE.restoreSpirit(hero, sprGain);
        if (gained > 0) duelLog(`⚖ The Reckoning restores +${gained} Spirit!`, 'spell');
      }
      if (hvNoCd) {
        delete hero.cooldowns[ab.id];
        if (dealt > 0) {
          const vHeal = ENGINE.applyHealing(hero, Math.max(1, Math.ceil(dealt * 0.15)));
          if (vHeal > 0) duelLog(`🔥 Holy Vengeance heals +${vHeal} HP (15% of ${dealt} dmg) & resets Smite cooldown!`, 'heal');
        }
      }
      const drainAmt = ENGINE.getEquipBonus(hero, 'drainResourceOnAttack');
      if (drainAmt > 0 && monster.team === 'player') {
        const dr = ENGINE.drainUnitResource(monster, drainAmt);
        if (dr.drained > 0) duelLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${monster.name}!`, 'spell');
      }
      AUDIO.spell();
      duelLog(`⚡ ${hero.name} uses Smite (${sprCost} SPR) — ⅓ of ${spiritBeforeSpend} remaining${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${dmg}! ${monster.name} takes ${dealt} dmg${hvNoCd ? ' [NO CD]' : ''}${sbTag}!`, 'spell');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'spirit_restore') {
      const amt = Math.ceil(hero.maxHp / 2);
      const healed = ENGINE.applyHealing(hero, amt);
      const cleansed = ENGINE.hasEquipFlag(hero, 'restoreCleansesNegatives') ? ENGINE.cleanseNegativeStatuses(hero) : 0;
      const dpPct = ENGINE.getEquipBonus(hero, 'restoreDealsDmgPct');
      if (dpPct > 0 && healed > 0 && monster.hp > 0) {
        const rDmg = Math.max(1, Math.ceil(healed * dpPct));
        const rDealt = ENGINE.applyDamage(st, monster, rDmg, hero, { isMagic: true });
        duelLog(`✨ Divine Protection deals ${rDealt} holy dmg (25% of ${healed} healed) to ${monster.name}!`, 'spell');
        duelFlash('monster', 'flash-hit');
      }
      AUDIO.heal();
      duelLog(`✚ ${hero.name} uses Restore (${sprCost} SPR) — +${healed} HP${cleansed > 0 ? ` • Cleansed ${cleansed} negative effect${cleansed === 1 ? '' : 's'}!` : ''}. Turn ends.`, 'heal');
      showDiceToast(`+${healed}`, 'Restore', `+${healed} HP${cleansed > 0 ? ` • -${cleansed} debuff` : ''} (ends turn)`, 'normal');
      duelFlash('hero', 'flash-heal');
    } else if (ab.kind === 'spirit_exorcise') {
      const rawEx = Math.min(sprCost, 30);
      const fullDmg = Math.round(rawEx * sb.mult);
      const d6 = DICE.rollDice('1d6').total;
      const isFull = d6 >= 5;
      const dmg = isFull ? fullDmg : Math.max(1, Math.ceil(fullDmg / 2));
      const dealt = ENGINE.applyDamage(st, monster, dmg, hero, { isMagic: true });
      if (ENGINE.hasEquipFlag(hero, 'exorciseDrainsAllResource') && monster.team === 'player') {
        const dr = ENGINE.drainUnitResource(monster, Infinity);
        if (dr.drained > 0) duelLog(`⚔ Holy Warrior drains ALL ${dr.drained} ${dr.label} from ${monster.name}!`, 'crit');
      } else {
        const drainAmt = ENGINE.getEquipBonus(hero, 'drainResourceOnAttack');
        if (drainAmt > 0 && monster.team === 'player') {
          const dr = ENGINE.drainUnitResource(monster, drainAmt);
          if (dr.drained > 0) duelLog(`⛓ Atonement drains ${dr.drained} ${dr.label} from ${monster.name}!`, 'spell');
        }
      }
      AUDIO[isFull ? 'crit' : 'spell']();
      duelLog(`☀ ${hero.name} unleashes Exorcise (${sprCost} SPR${exRem ? ' — remaining Spirit' : ' — all Spirit'}, d6=${d6} → ${isFull ? 'FULL' : 'HALF'} dmg) for ${dealt} dmg${sbTag}!`, isFull ? 'crit' : 'spell');
      showDiceToast(d6, isFull ? 'Exorcise: FULL!' : 'Exorcise: HALF', `d6=${d6} • ${isFull ? '5–6 full' : '1–4 half'} → ${dmg} dmg`, isFull ? 'crit' : 'normal');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'flat_dice_attack') {
      const spBonus = ab.manaCost ? ENGINE.getEquipBonus(hero, 'bonusSpellDmg') : 0;
      const r = DICE.rollDice(ab.dice, { bonus: spBonus });
      const dealt = ENGINE.applyDamage(st, monster, r.total * sb.mult, hero, { isMagic: !!ab.manaCost });
      AUDIO.crit();
      duelLog(`${ab.icon} ${hero.name} uses ${ab.name} (${manaCost > 0 ? `${manaCost} MP` : `${stmCost} STM`}) — rolled ${r.text}${sb.mult > 1 ? ` ×${sb.mult}` : ''}! ${monster.name} takes ${dealt} dmg${sbTag}!`, 'crit', r.text);
      showDiceToast(r.total * sb.mult, ab.name, `${r.text}${sbTag}`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'battle_rage_attack') {
      const dmg = (ab.flatDmg || 2) * sb.mult;
      const dealt = ENGINE.applyDamage(st, monster, dmg, hero);
      ENGINE.addStatus(hero, 'battle_rage', 3, { charges: 3 });
      AUDIO.crit();
      duelLog(`😡 ${hero.name} uses Battle Rage (${stmCost} STM) for ${dealt} dmg${sbTag}! Next 3 attacks deal +1 dmg!`, 'crit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'weapon_half_aoe') {
      const w = ENGINE.getWeapon(hero);
      const baseDmg = w.flatDamage !== undefined ? ENGINE.getBaseWeaponDamage(hero, w) : DICE.rollDice(w.damage).total;
      const cleaveDmg = Math.ceil(baseDmg / 2) * sb.mult;
      const dealtMain = ENGINE.applyDamage(st, monster, cleaveDmg, hero);
      const extras = STATE.getAllUnits().filter(
        (u) => u.uid !== monster.uid && ENGINE.canAttackTarget(st, hero, u) && ENGINE.distChebyshev(hero.x, hero.y, u.x, u.y) <= 1
      );
      extras.forEach((u) => ENGINE.applyDamage(st, u, cleaveDmg, hero));
      AUDIO.hit();
      duelLog(`🌀 ${hero.name} uses Cleave (${stmCost} STM): ½ of ${baseDmg} rounded up${sb.mult > 1 ? ` ×${sb.mult}` : ''} = ${cleaveDmg} dmg${sbTag}! ${monster.name} takes ${dealtMain}${extras.length ? ` (+${extras.length} nearby creature(s) hit!)` : ''}.`, 'hit');
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'buff') {
      if (ab.effect === 'surge') {
        hero.hasAction = true;
        AUDIO.levelUp();
        duelLog(`${hero.name} triggers Action Surge — Action restored!`, 'spell');
      } else {
        const isVoidR = ab.status === 'reincarnate' && ENGINE.hasEquipFlag(hero, 'voidReincarnate');
        const dur = isVoidR ? 99 : ((ab.status === 'reincarnate' && ENGINE.hasEquipFlag(hero, 'enhancedReincarnate')) ? 5 : (ab.duration || 2));
        ENGINE.addStatus(hero, ab.status, dur, { ...(ab.bonusAC ? { bonusAC: ab.bonusAC } : {}), ...(ab.charges ? { charges: ab.charges } : {}), ...(isVoidR ? { voidReincarnate: true } : {}) });
        if (ab.status === 'blocking') {
          hero.maxShieldArmor = hero.maxStamina || 10;
          hero.shieldArmor = hero.maxShieldArmor;
        }
        AUDIO.spell();
        duelLog(
          ab.status === 'blocking'
            ? `🛡 ${hero.name} uses Shield Block (${stmCost} STM) — gains ${hero.shieldArmor} Shield Armor for ${dur} turns (or until broken)! Excess dmg hits HP.`
            : ab.status === 'reincarnate'
              ? `☠ ${hero.name} casts Reincarnate (${corCost} COR) — ${isVoidR ? 'all fight, revives at 30% HP & COR (Voidrobe)' : `${dur} turns, revives at ${ENGINE.hasEquipFlag(hero, 'enhancedReincarnate') ? '75% HP & COR (Deathrobe)' : '50% HP & COR'}`}!`
              : `${hero.name} casts ${ab.name} (${RULES.STATUS_INFO[ab.status]?.name || ab.status} for ${dur}t)!`,
          'spell'
        );
        duelFlash('hero', 'flash-heal');
      }
    } else if (ab.kind === 'heal') {
      const bonus = (ab.addLevel ? hero.level : 0) + (ab.addSpellMod ? Math.max(0, spellMod) : 0);
      const r = DICE.rollDice(ab.healDice, { bonus });
      const healed = ENGINE.applyHealing(hero, r.total);
      AUDIO.heal();
      duelLog(`${hero.name} casts ${ab.name} and heals +${healed} HP!`, 'heal', r.text);
      duelFlash('hero', 'flash-heal');
    } else if (ab.kind === 'auto_hit') {
      const r = DICE.rollDice(ab.dice);
      const dealt = ENGINE.applyDamage(st, monster, r.total, hero);
      AUDIO.spell();
      duelLog(`${hero.name} blasts ${monster.name} with ${ab.name} for ${dealt} dmg!`, 'spell', r.text);
      duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'save_single' || ab.kind === 'aoe_save') {
      const dc = ENGINE.getSpellDC(hero);
      const save = ENGINE.resolveSavingThrow(monster, ab.saveAbility, dc);
      const r = DICE.rollDice(scaledDice);
      const amt = save.success ? (ab.halfOnSave ? Math.floor(r.total / 2) : 0) : r.total;
      const dealt = ENGINE.applyDamage(st, monster, amt, hero);
      if (!save.success && ab.inflictStatus && monster.hp > 0) ENGINE.addStatus(monster, ab.inflictStatus, ab.statusDuration || 2);
      AUDIO.spell();
      duelLog(`${hero.name} casts ${ab.name} — ${monster.name} takes ${dealt} dmg${save.success ? ' (saved)' : ''}!`, dealt > 0 ? 'spell' : 'miss', `${save.detail} | ${r.text}`);
      if (dealt > 0) duelFlash('monster', 'flash-hit');
    } else if (ab.kind === 'aoe_attack') {
      const res = ENGINE.resolveAttack(st, hero, monster, { label: ab.name, dice: ab.dice });
      if (res.hit) {
        AUDIO[res.crit ? 'crit' : 'hit']();
        duelLog(`${res.crit ? 'CRITICAL! ' : ''}${ab.name} deals ${res.damage} dmg!`, res.crit ? 'crit' : 'hit', res.detail);
        duelFlash('monster', 'flash-hit');
      } else {
        AUDIO.miss();
        duelLog(`${ab.name} misses!`, 'miss', res.detail);
      }
    } else if (ab.kind === 'attack' || ab.kind === 'spell_attack') {
      const hits = ab.hits || 1;
      const extra = ab.extraDiceByLevel ? ab.extraDiceByLevel[hero.level] : ab.extraDice;
      for (let i = 0; i < hits; i++) {
        if (monster.hp <= 0) break;
        const res = ENGINE.resolveAttack(st, hero, monster, {
          isSpell: ab.kind === 'spell_attack',
          label: ab.name,
          dice: ab.kind === 'spell_attack' ? scaledDice : undefined,
          extraDice: extra,
          atkBonus: ab.atkBonus || 0,
          inflictStatus: ab.inflictStatus,
          saveAbility: ab.saveAbility,
          statusDuration: ab.statusDuration,
        });
        if (res.hit) {
          AUDIO[res.crit ? 'crit' : 'hit']();
          duelLog(`${res.crit ? 'CRITICAL! ' : ''}${ab.name} hits for ${res.damage} dmg!`, res.crit ? 'crit' : 'hit', res.detail);
          duelFlash('monster', 'flash-hit');
        } else {
          AUDIO.miss();
          duelLog(`${ab.name} misses!`, 'miss', res.detail);
        }
        if (hits > 1 && monster.hp > 0) await sleep(240);
      }
    }

    if (monster.hp > 0 && ['wizard_bolt', 'shadow_bolt', 'flat_fixed_attack', 'burn_attack', 'freeze_attack', 'blind_attack', 'flat_dice_attack'].includes(ab.kind)) {
      triggerIceShards(hero, monster, true);
    }

    afterPlayerDuelAction();
  }

  function performDuelConsumable(itemUid) {
    if (!duel || duel.ended) return;
    const { hero, monster } = duel;
    const st = STATE.getState();
    const idx = hero.inventory.findIndex((i) => i.uid === itemUid);
    if (idx < 0) return;
    const data = RULES.ITEMS[hero.inventory[idx].id];
    if (!data) return;

    if (data.effect === 'cast_free') {
      performDuelAbility(data.spellId, true, itemUid);
      return;
    }
    if (data.effect === 'teleport_safe_zone') {
      openPortalModal(hero, true, 0, itemUid, 'Potion of Teleporting');
      return;
    }

    // Using a potion during combat counts as your turn (consumes Action)!
    const isPotion = data.effect === 'heal' || data.effect === 'cure_poison' || String(data.effect || '').startsWith('restore_');
    if (isPotion) {
      hero.hasAction = false;
      hero.hasBonusAction = false;
    } else if (data.actionType === 'bonus') {
      hero.hasBonusAction = false;
    } else {
      hero.hasAction = false;
    }
    hero.inventory.splice(idx, 1);

    if (data.effect === 'damage_throw') {
      const r = DICE.rollDice(data.dice);
      const dealt = ENGINE.applyDamage(st, monster, r.total, hero);
      AUDIO.hit();
      duelLog(`${hero.name} hurls ${data.name} for ${dealt} dmg!`, 'hit', r.text);
      duelFlash('monster', 'flash-hit');
    } else if (data.effect === 'restore_spirit') {
      const restored = ENGINE.restoreSpirit(hero, data.spiritAmount || data.amount || 6);
      AUDIO.spell();
      duelLog(`🧪 ${hero.name} drinks ${data.name} (+${restored} Spirit)!`, 'spell');
      duelFlash('hero', 'flash-heal');
    } else if (data.effect === 'restore_corruption') {
      const restored = ENGINE.restoreCorruption(hero, data.amount || 6);
      AUDIO.spell();
      duelLog(`🧪 ${hero.name} drinks ${data.name} (+${restored} Corruption)!`, 'spell');
      duelFlash('hero', 'flash-heal');
    } else if (data.effect === 'restore_dex') {
      const restored = ENGINE.restoreDex(hero, data.amount || 6);
      AUDIO.heal();
      duelLog(`🧪 ${hero.name} drinks ${data.name} (+${restored} Dexterity)!`, 'heal');
      duelFlash('hero', 'flash-heal');
    } else if (data.effect === 'restore_focus') {
      const restored = ENGINE.restoreFocus(hero, data.amount || 6);
      AUDIO.heal();
      duelLog(`🧪 ${hero.name} drinks ${data.name} (+${restored} Focus)!`, 'heal');
      duelFlash('hero', 'flash-heal');
    } else if (data.effect === 'restore_mana') {
      if (hero.usesSpirit) {
        const restored = ENGINE.restoreSpirit(hero, data.spiritAmount || 6);
        AUDIO.spell();
        duelLog(`🔵 ${hero.name} drinks ${data.name} (+${restored} Spirit)!`, 'spell');
      } else if (hero.usesMana) {
        const restored = ENGINE.restoreMana(hero, data.manaAmount || 6);
        AUDIO.spell();
        duelLog(`🔵 ${hero.name} drinks ${data.name} (+${restored} Mana)!`, 'spell');
      } else if (hero.usesCorruption) {
        const restored = ENGINE.restoreCorruption(hero, data.manaAmount || 6);
        AUDIO.spell();
        duelLog(`🔵 ${hero.name} drinks ${data.name} (+${restored} Corruption)!`, 'spell');
      } else {
        const restored = ENGINE.restoreManaSlots(hero, data.amount || 2);
        AUDIO.spell();
        duelLog(`🔵 ${hero.name} drinks ${data.name} (+${restored} spell slot(s))!`, 'spell');
      }
      duelFlash('hero', 'flash-heal');
    } else if (data.effect === 'restore_stamina') {
      if (hero.usesDex) {
        const restored = ENGINE.restoreDex(hero, data.amount || 6);
        AUDIO.heal();
        duelLog(`🟡 ${hero.name} drinks ${data.name} (+${restored} Dexterity)!`, 'heal');
      } else if (hero.usesFocus) {
        const restored = ENGINE.restoreFocus(hero, data.amount || 6);
        AUDIO.heal();
        duelLog(`🟡 ${hero.name} drinks ${data.name} (+${restored} Focus)!`, 'heal');
      } else {
        const restored = ENGINE.restoreStamina(hero, data.amount || 6);
        AUDIO.heal();
        duelLog(`🟡 ${hero.name} drinks ${data.name} (+${restored} Stamina)!`, 'heal');
      }
      duelFlash('hero', 'flash-heal');
    } else {
      const r = DICE.rollDice(data.dice || '2d6+4');
      const healed = ENGINE.applyHealing(hero, r.total);
      if (data.effect === 'cure_poison') ENGINE.removeStatus(hero, 'poisoned');
      AUDIO.heal();
      duelLog(`🔴 ${hero.name} drinks ${data.name} (+${healed} HP${data.effect === 'cure_poison' ? ', Poison cured!' : ''})!`, 'heal', r.text);
      duelFlash('hero', 'flash-heal');
    }

    afterPlayerDuelAction();
  }

  function tickUnitStatusesInDuel(unit, sideLabel) {
    const st = STATE.getState();
    if (Array.isArray(unit.burnStacks) && unit.burnStacks.length > 0) {
      const stackDmg = unit.burnStacks.reduce((s, b) => s + (b.dmg || 1), 0);
      unit.burnStacks = unit.burnStacks.map((b) => ({ ...b, turns: b.turns - 1 })).filter((b) => b.turns > 0);
      const dealt = ENGINE.applyDamage(st, unit, stackDmg, sideLabel === 'monster' ? duel.hero : duel.monster);
      duelLog(`🔥 ${unit.name} takes ${dealt} stacking Dragonfire dmg! (${unit.burnStacks.length} stack${unit.burnStacks.length === 1 ? '' : 's'} left)`, 'hit');
      duelFlash(sideLabel, 'flash-hit');
    }
    if (Array.isArray(unit.bleedStacks) && unit.bleedStacks.length > 0 && unit.hp > 0) {
      const stackDmg = unit.bleedStacks.reduce((s, b) => s + (b.dmg || 1), 0);
      unit.bleedStacks = unit.bleedStacks.map((b) => ({ ...b, turns: b.turns - 1 })).filter((b) => b.turns > 0);
      const dealt = ENGINE.applyDamage(st, unit, stackDmg, sideLabel === 'monster' ? duel.hero : duel.monster);
      duelLog(`🩸 ${unit.name} takes ${dealt} stacking Bleed dmg! (${unit.bleedStacks.length} stack${unit.bleedStacks.length === 1 ? '' : 's'} left)`, 'hit');
      duelFlash(sideLabel, 'flash-hit');
    }
    if (ENGINE.hasStatus(unit, 'burning') && unit.hp > 0) {
      const bSt = ENGINE.getStatus(unit, 'burning');
      const amt = bSt?.dmgPerTurn !== undefined ? bSt.dmgPerTurn : DICE.rollDice('1d4').total;
      const dealt = ENGINE.applyDamage(st, unit, amt, sideLabel === 'monster' ? duel.hero : duel.monster);
      duelLog(`🔥 ${unit.name} takes ${dealt} Burn dmg!`, 'hit');
      duelFlash(sideLabel, 'flash-hit');
    }
    if (ENGINE.hasStatus(unit, 'bleeding') && unit.hp > 0) {
      const bl = ENGINE.getStatus(unit, 'bleeding');
      const amt = bl?.dmgPerTurn !== undefined ? bl.dmgPerTurn : 3;
      const dealt = ENGINE.applyDamage(st, unit, amt, sideLabel === 'monster' ? duel.hero : duel.monster);
      duelLog(`🩸 ${unit.name} takes ${dealt} Bleed dmg (Backstabber)!`, 'hit');
      duelFlash(sideLabel, 'flash-hit');
    }
    if (ENGINE.hasStatus(unit, 'poisoned') && unit.hp > 0) {
      ENGINE.applyDamage(st, unit, 2, sideLabel === 'monster' ? duel.hero : duel.monster);
      duelLog(`${unit.name} takes 2 Poison dmg!`, 'hit');
      duelFlash(sideLabel, 'flash-hit');
    }
    unit.statuses = (unit.statuses || []).map((s) => ((s.id === 'crippled' || s.id === 'malice' || s.id === 'rogue_dodge' || s.id === 'battle_rage' || s.id === 'silenced') ? s : { ...s, duration: s.duration - 1 })).filter((s) => s.duration > 0);
    if (!ENGINE.hasStatus(unit, 'blocking') && (unit.shieldArmor || 0) > 0) unit.shieldArmor = 0;
    for (const k of Object.keys(unit.cooldowns || {})) {
      unit.cooldowns[k] -= 1;
      if (unit.cooldowns[k] <= 0) delete unit.cooldowns[k];
    }
  }

  function runDuelMonsterTurn() {
    if (!duel || duel.ended) return;
    duel.busy = true;
    const st = STATE.getState();
    const { hero, monster } = duel;

    // Summoned Wolf companion(s) bite at the end of the Hunter's action before monster counterattacks!
    if (hero.wolves?.length && monster.hp > 0 && !duel.hero.hasAction) {
      for (let wi = 0; wi < hero.wolves.length; wi++) {
        if (monster.hp <= 0) break;
        const wf = hero.wolves[wi];
        if (wf.isSprite) continue;
        if (wf.accuracy !== undefined && wf.accuracy < 100) {
          const accRoll = DICE.randInt(1, 100);
          if (accRoll > wf.accuracy) {
            duelLog(`${wf.icon || '🐺'} ${wf.name}${hero.wolves.length > 1 ? ` ${wi + 1}` : ''} misses ${monster.name}! (${accRoll}/100 > ${wf.accuracy}%)`, 'miss');
            continue;
          }
        }
        const wDmg = wf.dynamicBaseDmg ? ENGINE.getBaseWeaponDamage(hero) : wf.dmg;
        const dealt = ENGINE.applyDamage(st, monster, wDmg, hero);
        duelLog(`${wf.icon || '🐺'} ${wf.name}${hero.wolves.length > 1 ? ` ${wi + 1}` : ''} ${wf.isDemon ? 'strikes' : 'bites'} ${monster.name} for ${dealt} dmg!`, 'hit');
        duelFlash('monster', 'flash-hit');
      }
      if (checkDuelOutcome()) return;
    }

    // 1. Tick monster status effects & cooldowns
    const wasFrozen = ENGINE.hasStatus(monster, 'frozen');
    const wasStunned = ENGINE.hasStatus(monster, 'stunned');
    tickUnitStatusesInDuel(monster, 'monster');
    if (checkDuelOutcome()) return;

    // 2. Monster chooses its strongest ready attack (or skips turn if Frozen or Stunned!)
    const dist = ENGINE.distChebyshev(hero.x, hero.y, monster.x, monster.y);
    const monSilenced = ENGINE.hasStatus(monster, 'silenced');
    if (monSilenced) ENGINE.removeStatus(monster, 'silenced');
        if (wasStunned) {
      ENGINE.removeStatus(monster, 'stunned');
      AUDIO.spell();
      duelLog(`💫 ${monster.name} is STUNNED and skips its turn!`, 'spell');
    } else if (wasFrozen) {
      ENGINE.removeStatus(monster, 'frozen');
      AUDIO.spell();
      duelLog(`❄ ${monster.name} is FROZEN and skips its turn!`, 'spell');
    } else if (!monSilenced && monster.aoeSpell && !monster.cooldowns.aoeSpell && DICE.randInt(1, 100) <= 45) {
      const sp = monster.aoeSpell;
      monster.cooldowns.aoeSpell = sp.cooldown || 3;
      const save = ENGINE.resolveSavingThrow(hero, sp.saveAbility, sp.dc);
      const r = DICE.rollDice(sp.dice);
      const amt = save.success ? Math.floor(r.total / 2) : r.total;
      const wolfHpBeforeAoe = (hero.wolves || []).reduce((s, w) => s + w.hp, 0);
      const dealt = ENGINE.applyDamage(st, hero, amt, monster, { isMagic: true });
      const wolfHpAfterAoe = (hero.wolves || []).reduce((s, w) => s + w.hp, 0);
      if (wolfHpBeforeAoe > wolfHpAfterAoe) {
        duelLog(`🐺 Wolf pack absorbed ${wolfHpBeforeAoe - wolfHpAfterAoe} dmg for ${hero.name}! (${hero.wolves.length ? `${hero.wolves.length} wolf(ves) left` : 'pack defeated'})`, 'spell');
      }
      if (dealt === 0 && amt > 0) {
        AUDIO.spell();
        duelLog(`🛡/🌑 ${hero.name} takes 0 dmg from ${monster.name}’s ${sp.name}!`, 'spell', `${save.detail} | ${r.text}`);
        duelFlash('hero', 'flash-heal');
      } else {
        if (!save.success && sp.inflict && hero.hp > 0) ENGINE.addStatus(hero, sp.inflict, 2);
        AUDIO.spell();
        duelLog(`${monster.name} unleashes ${sp.name}! ${hero.name} takes ${dealt} dmg${save.success ? ' (saved ½)' : ''}!`, save.success ? 'spell' : 'hit', `${save.detail} | ${r.text}`);
        duelFlash('hero', 'flash-hit');
      }
    } else {
      const wolfHpBefore = (hero.wolves || []).reduce((s, w) => s + w.hp, 0);
      const weapon = (dist > 1 && monster.ranged) ? monster.ranged : monster.attack;
      const res = ENGINE.resolveAttack(st, monster, hero, {
        weapon,
        label: weapon.name,
        dice: weapon.dice,
        inflictStatus: weapon.inflict || null,
        saveAbility: weapon.saveAbility || 'CON',
        saveDC: 12,
      });
      const wolfHpAfter = (hero.wolves || []).reduce((s, w) => s + w.hp, 0);
      if (wolfHpBefore > wolfHpAfter) {
        duelLog(`🐺 Wolf pack absorbed ${wolfHpBefore - wolfHpAfter} dmg for ${hero.name}! (${hero.wolves.length ? `${hero.wolves.length} wolf(ves) left` : 'pack defeated'})`, 'spell');
      }
      if (res.blocked) {
        const aLeft = ENGINE.hasStatus(hero, 'blocking') ? (hero.shieldArmor || 0) : null;
        AUDIO.spell();
        duelLog(`🛡 ${hero.name}’s Shield Block absorbs damage from ${monster.name}’s ${weapon.name}${aLeft !== null ? ` (${aLeft} armor left)` : ''}!`, 'spell', res.detail);
        duelFlash('hero', 'flash-heal');
      } else if (res.hit) {
        AUDIO[res.crit ? 'crit' : 'hit']();
        duelLog(`${res.crit ? 'CRITICAL! ' : ''}${monster.name} hits with ${weapon.name} for ${res.damage} dmg!`, res.crit ? 'crit' : 'hit', res.detail);
        duelFlash('hero', 'flash-hit');
      } else {
        AUDIO.miss();
        duelLog(`${monster.name} misses with ${weapon.name}!`, 'miss', res.detail);
      }
    }

    if (checkDuelOutcome()) return;

    // 3. Start next Duel Round — tick player status effects & restore Action/Bonus!
    duel.round += 1;
    tickUnitStatusesInDuel(hero, 'hero');
    if (checkDuelOutcome()) return;
    if (Array.isArray(hero.wolves) && hero.wolves.some((c) => c.isSprite) && monster.hp > 0) {
      const remaining = [];
      for (const c of hero.wolves) {
        if (c.isSprite) {
          if (c.justSpawned) { c.justSpawned = false; remaining.push(c); }
          else {
            const expDmg = Math.max(1, Math.round(ENGINE.getBaseWeaponDamage(hero) * (ENGINE.getSetBonus(hero).mult || 1) * 2));
            const dealt = ENGINE.applyDamage(st, monster, expDmg, hero, { isMagic: true, noDouble: true });
            AUDIO.crit();
            duelLog(`✨ ${hero.name}’s Sprite survived and EXPLODES for ${dealt} dmg (200% scaled Bolt)!`, 'crit');
            duelFlash('monster', 'flash-hit');
          }
        } else remaining.push(c);
      }
      hero.wolves = remaining;
      if (checkDuelOutcome()) return;
    }

    hero.hasAction = true;
    hero.hasBonusAction = true;
    hero.usedQuickJabThisTurn = false;
    hero.quickJabUsesThisTurn = 0;
    hero.usedDeathdealerStunThisTurn = false;
    duel.busy = false;
    duelLog(`— Duel Round ${duel.round} —`, 'sys');
    renderDuel();
    refreshAllUI();
  }

  function openPortalModal(hero, fromDuel = false, manaCost = 0, consumeItemUid = null, titleOverride = null) {
    const st = STATE.getState();
    const title = titleOverride || 'Summon Portal';
    openModal(`
      <h3>🌀 ${escapeHtml(title)}</h3>
      <p style="color:var(--text-muted);">${manaCost > 0 ? `Spend <strong>${manaCost} Mana</strong> to ` : consumeItemUid ? `Use <strong>${escapeHtml(title)}</strong> to ` : ''}${fromDuel ? 'end the fight immediately and teleport ' : 'teleport '}<strong>${escapeHtml(hero.name)}</strong> to any of the four corner Safe Zones:</p>
      <div class="corner-grid">
        ${st.floor.safeZones.map((z) => `
          <div class="corner-card" data-portal="${z.id}" style="border-color:${z.color};">
            <div style="font-size:24px; margin-bottom:4px;">🌀</div>
            <div style="font-weight:700; color:${z.color};">${z.name}</div>
            <div style="font-size:11px; color:var(--text-muted);">3×3 Safe Zone &amp; Shop</div>
          </div>`).join('')}
      </div>
      <div class="modal-actions"><button class="btn" id="portal-cancel">Cancel</button></div>
    `, false);
    const cancelBtn = $('portal-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    $('modal-card').querySelectorAll('[data-portal]').forEach((card) => card.addEventListener('click', () => {
      if (manaCost > 0) ENGINE.spendMana(hero, manaCost);
      if (consumeItemUid) {
        const idx = (hero.inventory || []).findIndex((it) => it.uid === consumeItemUid);
        if (idx >= 0) hero.inventory.splice(idx, 1);
      }
      const z = st.floor.safeZones.find((sz) => sz.id === card.dataset.portal) || st.floor.safeZones[0];
      let spot = { x: z.spawn.x, y: z.spawn.y };
      if (ENGINE.unitAt(st, spot.x, spot.y, hero.uid)) {
        for (let y = z.y1; y <= z.y2; y++) {
          for (let x = z.x1; x <= z.x2; x++) {
            if (!ENGINE.unitAt(st, x, y, hero.uid)) { spot = { x, y }; break; }
          }
        }
      }
      hero.x = spot.x;
      hero.y = spot.y;
      if (consumeItemUid) hero.hasBonusAction = false;
      else hero.hasAction = false;
      if (duel) {
        duel = null;
        $('duel-overlay').classList.add('hidden');
      }
      closeModal();
      AUDIO.spell();
      renderer.centerOnTile(hero.x, hero.y);
      renderer.addBurst(hero.x, hero.y, consumeItemUid ? '#c084fc' : '#60a5fa', 22);
      renderer.addFloat(hero.x, hero.y, consumeItemUid ? 'TELEPORT!' : 'PORTAL!', consumeItemUid ? '#e9d5ff' : '#93c5fd', true);
      STATE.addLog(`🌀 ${hero.name} ${consumeItemUid ? 'drinks a Potion of Teleporting' : 'summons a portal'}${fromDuel ? ', escapes combat,' : ''} and teleports to ${z.name}!`, 'spell');
      resetToMoveMode();
      refreshAllUI();
    }));
  }

  function openRespawnModalAfterDuel(hero, wasAmbush = false) {
    const st = STATE.getState();
    openModal(`
      <h3>💀 ${escapeHtml(hero.name)} Was Slain!</h3>
      <p style="color:var(--text-muted);">Choose any of the <strong>four corner Safe Zones</strong> to respawn at full HP &amp; spell slots:</p>
      <div class="corner-grid">
        ${st.floor.safeZones.map((z) => `
          <div class="corner-card" data-corner="${z.id}" style="border-color:${z.color};">
            <div style="font-size:24px; margin-bottom:4px;">🛡</div>
            <div style="font-weight:700; color:${z.color};">${z.name}</div>
            <div style="font-size:11px; color:var(--text-muted);">3×3 Safe Zone &amp; Shop</div>
          </div>`).join('')}
      </div>
    `, true);
    $('modal-card').querySelectorAll('[data-corner]').forEach((card) => card.addEventListener('click', () => {
      const z = ENGINE.respawnPlayerAtCorner(st, hero, card.dataset.corner);
      AUDIO.heal();
      closeModal();
      renderer.centerOnTile(hero.x, hero.y);
      renderer.addBurst(hero.x, hero.y, z.color, 18);
      const cur = STATE.getActiveUnit();
      // If a different player was ambushed during cur's turn, resume cur's turn instead of skipping it!
      if (wasAmbush && cur && cur.uid !== hero.uid && cur.team === 'player') {
        refreshAllUI();
        if (isOnline()) broadcastOnlineNow();
        renderer.centerOnTile(cur.x, cur.y);
        if (cur.needsRespawn) openRespawnModal(cur);
        else showPassBanner(cur);
      } else {
        handleEndTurn();
      }
    }));
  }

  window.Emberfall.UI = { init };
})();
