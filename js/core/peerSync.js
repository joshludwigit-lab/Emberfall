(function () {
  window.Emberfall = window.Emberfall || {};

  // Zero-account public WebSocket relay (itty.ws, port 443 WSS, 100 KB max payload).
  // Replaces WebRTC/PeerJS so phones work reliably across client-isolated Wi-Fi,
  // iOS Safari, Android Chrome, and 5G/LTE cellular with no ICE/TURN failures.
  const WS_BASE = 'wss://itty.ws/c/emberfall-room-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  let ws = null;
  let intentionalClose = false;
  let reconnectTimer = null;
  let myPeerId = null;
  let hostPeerId = null;
  let mode = null; // null | 'host' | 'guest'
  let roomCode = null;
  let lobbyPlayers = []; // [{ peerId, heroUid, name, race, classId, color, isHost }]
  let localHeroUid = null;
  let localHeroDraft = null;
  let seq = 0;
  let matchStarted = false;
  let signalStatus = 'offline'; // 'offline' | 'connecting' | 'online' | 'reconnecting'
  let wakeLock = null;
  let pendingJoinResolve = null;
  let pendingJoinReject = null;
  let pendingJoinTimer = null;
  let pendingJoinRetries = 0;
  let listeners = [];

  function emit(type, payload) {
    listeners.forEach((fn) => {
      try { fn(type, payload); } catch (e) { console.error('[PeerSync listener]', e); }
    });
  }

  function on(fn) {
    listeners.push(fn);
    return () => { listeners = listeners.filter((f) => f !== fn); };
  }

  function generateCode() {
    let out = '';
    for (let i = 0; i < 4; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return out;
  }

  function isAvailable() {
    return typeof window.WebSocket === 'function';
  }

  function isActive() {
    return mode !== null && ws !== null;
  }

  function isHost() {
    return mode === 'host';
  }

  function getInfo() {
    return {
      active: isActive(),
      mode,
      isHost: isHost(),
      roomCode,
      localHeroUid,
      matchStarted,
      signalStatus,
      lobbyPlayers: lobbyPlayers.slice(),
      peerCount: lobbyPlayers.length,
    };
  }

  function setLocalHeroUid(uid) {
    localHeroUid = uid;
  }

  function getInviteUrl() {
    if (!roomCode) return '';
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('room', roomCode);
      return u.toString();
    } catch {
      return `${window.location.pathname}?room=${roomCode}`;
    }
  }

  function setSignalStatus(status, detail = '') {
    signalStatus = status;
    emit('signal_status', { status, detail, roomCode });
  }

  async function requestWakeLock() {
    try {
      if (typeof navigator !== 'undefined' && navigator.wakeLock && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLock) {
      try { wakeLock.release(); } catch {}
      wakeLock = null;
    }
  }

  function clearJoinTimers() {
    if (pendingJoinTimer) { clearTimeout(pendingJoinTimer); pendingJoinTimer = null; }
  }

  function sendRaw(msg) {
    if (!ws || ws.readyState !== window.WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch (e) {
      console.warn('[PeerSync send]', e);
      return false;
    }
  }

  function broadcastLobby() {
    if (!isHost()) return;
    sendRaw({ type: 'lobby_update', roomCode, hostId: myPeerId, players: lobbyPlayers });
    emit('lobby_update', { roomCode, players: lobbyPlayers.slice() });
  }

  function handleAppMessage(senderUid, msg) {
    if (!msg || !msg.type) return;

    if (isHost()) {
      if (msg.type === 'join_req') {
        if (matchStarted) {
          sendRaw({ type: 'error', to: senderUid, message: 'This match has already started.' });
          return;
        }
        if (lobbyPlayers.length >= 5 && !lobbyPlayers.some((p) => p.peerId === senderUid)) {
          sendRaw({ type: 'error', to: senderUid, message: 'Room is full (5/5 players).' });
          return;
        }
        const hero = msg.hero || {};
        const existing = lobbyPlayers.find((p) => p.peerId === senderUid);
        if (existing) {
          existing.name = String(hero.name || existing.name).slice(0, 18);
          existing.race = hero.race || existing.race;
          existing.classId = hero.classId || existing.classId;
          existing.color = hero.color || existing.color;
        } else {
          lobbyPlayers.push({
            peerId: senderUid,
            heroUid: null,
            name: String(hero.name || `Player ${lobbyPlayers.length + 1}`).slice(0, 18),
            race: hero.race || 'human',
            classId: hero.classId || 'fighter',
            color: hero.color || '#60a5fa',
            isHost: false,
          });
        }
        broadcastLobby();
      } else if (msg.type === 'update_hero') {
        const p = lobbyPlayers.find((x) => x.peerId === senderUid);
        if (p && !matchStarted && msg.hero) {
          p.name = String(msg.hero.name || p.name).slice(0, 18);
          p.race = msg.hero.race || p.race;
          p.classId = msg.hero.classId || p.classId;
          p.color = msg.hero.color || p.color;
          broadcastLobby();
        }
      } else if (msg.type === 'player_leave') {
        if (!matchStarted) {
          lobbyPlayers = lobbyPlayers.filter((x) => x.peerId !== senderUid);
          broadcastLobby();
        } else {
          emit('peer_left', { peerId: senderUid });
        }
      } else if (msg.type === 'state_sync') {
        if (typeof msg.seq === 'number' && msg.seq <= seq) return;
        seq = msg.seq || (seq + 1);
        emit('state_sync', { seq, state: msg.state, duel: msg.duel || null });
      }
      return;
    }

    // Guest message handling
    if (msg.type === 'error') {
      if (msg.to && msg.to !== myPeerId) return;
      if (pendingJoinReject) {
        const rej = pendingJoinReject;
        pendingJoinResolve = null;
        pendingJoinReject = null;
        clearJoinTimers();
        leaveRoom();
        rej(new Error(msg.message || 'Connection error.'));
      } else {
        emit('error', { message: msg.message || 'Connection error.' });
      }
    } else if (msg.type === 'lobby_update') {
      if (msg.hostId) hostPeerId = msg.hostId;
      roomCode = msg.roomCode || roomCode;
      lobbyPlayers = Array.isArray(msg.players) ? msg.players : [];
      if (pendingJoinResolve) {
        const res = pendingJoinResolve;
        pendingJoinResolve = null;
        pendingJoinReject = null;
        clearJoinTimers();
        res({ roomCode, peerId: myPeerId });
      }
      emit('lobby_update', { roomCode, players: lobbyPlayers.slice() });
    } else if (msg.type === 'game_start') {
      matchStarted = true;
      seq = msg.seq || 1;
      lobbyPlayers = Array.isArray(msg.players) ? msg.players : lobbyPlayers;
      const mine = lobbyPlayers.find((p) => p.peerId === myPeerId);
      if (mine && mine.heroUid) localHeroUid = mine.heroUid;
      emit('game_start', { seq, state: msg.state, players: lobbyPlayers.slice(), localHeroUid });
    } else if (msg.type === 'state_sync') {
      if (typeof msg.seq === 'number' && msg.seq <= seq) return;
      seq = msg.seq || (seq + 1);
      emit('state_sync', { seq, state: msg.state, duel: msg.duel || null });
    } else if (msg.type === 'player_leave' && hostPeerId && senderUid === hostPeerId) {
      emit('disconnected', { message: 'Host closed the room.' });
    }
  }

  function openSocket(code, handlers) {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (ws) {
      const old = ws;
      ws = null;
      try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch {}
    }
    const socket = new window.WebSocket(`${WS_BASE}${code}`);
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      setSignalStatus('online');
      if (handlers?.onOpen) handlers.onOpen();
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      let packet = null;
      try { packet = JSON.parse(event.data); } catch { return; }
      if (!packet) return;

      // itty.ws system join event gives this client its assigned uid
      if (packet.type === 'join' && packet.self && packet.uid) {
        const prevId = myPeerId;
        myPeerId = packet.uid;
        if (handlers?.onSelfUid) handlers.onSelfUid(myPeerId, prevId);
        return;
      }

      if (packet.type === 'leave' && packet.uid) {
        if (isHost()) {
          if (!matchStarted) {
            const before = lobbyPlayers.length;
            lobbyPlayers = lobbyPlayers.filter((x) => x.peerId !== packet.uid);
            if (lobbyPlayers.length !== before) broadcastLobby();
          } else {
            emit('peer_left', { peerId: packet.uid });
          }
        }
        return;
      }

      if (packet.message && typeof packet.message === 'object') {
        handleAppMessage(packet.uid || 'remote', packet.message);
      }
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      if (handlers?.onError) handlers.onError();
    };

    socket.onclose = () => {
      if (ws !== socket || intentionalClose) return;
      setSignalStatus('reconnecting');
      reconnectTimer = setTimeout(() => {
        if (!intentionalClose && mode && roomCode) {
          openSocket(roomCode, handlers);
        }
      }, 1200);
    };
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && mode && roomCode && !intentionalClose) {
        if (mode === 'host') requestWakeLock();
        if (!ws || ws.readyState === window.WebSocket.CLOSED || ws.readyState === window.WebSocket.CLOSING) {
          setSignalStatus('reconnecting');
          openSocket(roomCode, activeHandlers);
        }
      }
    });
  }

  let activeHandlers = null;

  function hostRoom(heroDraft) {
    return new Promise((resolve, reject) => {
      if (!isAvailable()) {
        reject(new Error('WebSockets are not supported on this browser.'));
        return;
      }
      leaveRoom();
      intentionalClose = false;
      const code = generateCode();
      mode = 'host';
      roomCode = code;
      matchStarted = false;
      seq = 0;
      localHeroDraft = { ...heroDraft };
      setSignalStatus('connecting');

      let settled = false;
      const failTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          leaveRoom();
          reject(new Error('Could not reach online relay server. Check your internet connection.'));
        }
      }, 10000);

      activeHandlers = {
        onSelfUid: (id, prevId) => {
          hostPeerId = id;
          requestWakeLock();
          if (!settled) {
            clearTimeout(failTimer);
            settled = true;
            lobbyPlayers = [{
              peerId: id,
              heroUid: null,
              name: String(heroDraft.name || 'Host').slice(0, 18),
              race: heroDraft.race || 'human',
              classId: heroDraft.classId || 'fighter',
              color: heroDraft.color || '#f97316',
              isHost: true,
            }];
            emit('lobby_update', { roomCode: code, players: lobbyPlayers.slice() });
            resolve({ roomCode: code, peerId: id });
          } else {
            // Reconnected after mobile sleep — keep existing players & re-broadcast lobby!
            const me = lobbyPlayers.find((p) => p.isHost || p.peerId === prevId);
            if (me) me.peerId = id;
            if (!matchStarted) broadcastLobby();
          }
        },
        onError: () => {
          if (!settled) {
            clearTimeout(failTimer);
            settled = true;
            leaveRoom();
            reject(new Error('Could not create online room. Check your internet connection.'));
          }
        },
      };

      openSocket(code, activeHandlers);
    });
  }

  function joinRoom(codeRaw, heroDraft, onStatus = null) {
    return new Promise((resolve, reject) => {
      if (!isAvailable()) {
        reject(new Error('WebSockets are not supported on this browser.'));
        return;
      }
      const rawStr = String(codeRaw || '').trim();
      const roomParam = rawStr.match(/[?&]room=([A-Za-z0-9]{4})/i);
      const code = (roomParam ? roomParam[1] : rawStr).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (code.length !== 4) {
        reject(new Error('Enter a valid 4-character Room Code.'));
        return;
      }
      leaveRoom();
      intentionalClose = false;
      mode = 'guest';
      roomCode = code;
      matchStarted = false;
      seq = 0;
      localHeroDraft = { ...heroDraft };
      pendingJoinResolve = resolve;
      pendingJoinReject = reject;
      pendingJoinRetries = 0;
      setSignalStatus('connecting');
      if (onStatus) onStatus(`Connecting to room "${code}"…`);

      const sendJoinAttempt = () => {
        if (!pendingJoinResolve || intentionalClose) return;
        pendingJoinRetries += 1;
        sendRaw({ type: 'join_req', hero: localHeroDraft });
        if (onStatus && pendingJoinRetries > 1) {
          onStatus(`Searching for room "${code}"… (attempt ${pendingJoinRetries}/4)`);
        }
        clearJoinTimers();
        if (pendingJoinRetries < 4) {
          pendingJoinTimer = setTimeout(sendJoinAttempt, 2200);
        } else {
          pendingJoinTimer = setTimeout(() => {
            if (pendingJoinReject) {
              const rej = pendingJoinReject;
              pendingJoinResolve = null;
              pendingJoinReject = null;
              leaveRoom();
              rej(new Error(`Room "${code}" could not be found. Make sure the host's phone is showing "Room Live" and double-check the code.`));
            }
          }, 3000);
        }
      };

      activeHandlers = {
        onSelfUid: () => {
          if (pendingJoinResolve) {
            pendingJoinRetries = 0;
            sendJoinAttempt();
          } else if (!matchStarted) {
            sendRaw({ type: 'join_req', hero: localHeroDraft });
          }
        },
        onError: () => {
          if (pendingJoinReject) {
            const rej = pendingJoinReject;
            pendingJoinResolve = null;
            pendingJoinReject = null;
            clearJoinTimers();
            leaveRoom();
            rej(new Error('Could not reach online relay server. Check your internet connection.'));
          }
        },
      };

      openSocket(code, activeHandlers);
    });
  }

  function updateLocalHeroDraft(heroDraft) {
    localHeroDraft = { ...heroDraft };
    if (!isActive() || matchStarted) return;
    if (isHost()) {
      const me = lobbyPlayers.find((p) => p.isHost);
      if (me) {
        me.name = String(heroDraft.name || me.name).slice(0, 18);
        me.race = heroDraft.race || me.race;
        me.classId = heroDraft.classId || me.classId;
        me.color = heroDraft.color || me.color;
        broadcastLobby();
      }
    } else {
      sendRaw({ type: 'update_hero', hero: heroDraft });
    }
  }

  function startOnlineMatch(stateSnapshot, playerMappings) {
    if (!isHost()) return;
    matchStarted = true;
    seq = 1;
    playerMappings.forEach((m) => {
      const lp = lobbyPlayers.find((p) => p.peerId === m.peerId);
      if (lp) lp.heroUid = m.heroUid;
    });
    const me = lobbyPlayers.find((p) => p.isHost);
    if (me) localHeroUid = me.heroUid;
    sendRaw({ type: 'game_start', seq, state: stateSnapshot, players: lobbyPlayers });
  }

  function broadcastState(stateSnapshot, duelSnapshot = null) {
    if (!isActive() || !matchStarted) return;
    seq += 1;
    sendRaw({ type: 'state_sync', seq, state: stateSnapshot, duel: duelSnapshot || null });
  }

  function leaveRoom() {
    intentionalClose = true;
    clearJoinTimers();
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    pendingJoinResolve = null;
    pendingJoinReject = null;
    releaseWakeLock();
    if (ws && ws.readyState === window.WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'player_leave' })); } catch {}
    }
    if (ws) {
      const old = ws;
      ws = null;
      try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch {}
    }
    myPeerId = null;
    hostPeerId = null;
    mode = null;
    roomCode = null;
    lobbyPlayers = [];
    localHeroUid = null;
    localHeroDraft = null;
    matchStarted = false;
    seq = 0;
    signalStatus = 'offline';
    activeHandlers = null;
  }

  window.Emberfall.PEER = {
    on,
    isAvailable,
    isActive,
    isHost,
    getInfo,
    setLocalHeroUid,
    getInviteUrl,
    hostRoom,
    joinRoom,
    updateLocalHeroDraft,
    startOnlineMatch,
    broadcastState,
    leaveRoom,
  };
})();
