(function () {
  window.Emberfall = window.Emberfall || {};

  const PEER_PREFIX = 'emberfall-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const PEER_OPTIONS = {
    host: '0.peerjs.com',
    port: 443,
    path: '/',
    secure: true,
    config: {
      iceCandidatePoolSize: 2,
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:openrelay.metered.ca:80' },
        {
          urls: 'turn:openrelay.metered.ca:80',
          username: 'openrelayproject',
          credential: 'openrelayproject',
        },
        {
          urls: 'turn:openrelay.metered.ca:443',
          username: 'openrelayproject',
          credential: 'openrelayproject',
        },
        {
          urls: 'turn:openrelay.metered.ca:443?transport=tcp',
          username: 'openrelayproject',
          credential: 'openrelayproject',
        },
        {
          urls: 'turns:openrelay.metered.ca:443?transport=tcp',
          username: 'openrelayproject',
          credential: 'openrelayproject',
        },
      ],
    },
  };

  let peer = null;
  let mode = null; // null | 'host' | 'guest'
  let roomCode = null;
  let hostConn = null; // guest -> host
  let guestConns = new Map(); // host: peerId -> DataConnection
  let lobbyPlayers = []; // [{ peerId, heroUid, name, race, classId, color, isHost }]
  let localHeroUid = null;
  let seq = 0;
  let matchStarted = false;
  let signalStatus = 'offline'; // 'offline' | 'connecting' | 'online' | 'reconnecting'
  let wakeLock = null;
  let listeners = [];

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

  function setSignalStatus(status, detail = '') {
    signalStatus = status;
    emit('signal_status', { status, detail, roomCode });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && peer && !peer.destroyed) {
        if (mode === 'host') requestWakeLock();
        if (peer.disconnected) {
          setSignalStatus('reconnecting');
          try { peer.reconnect(); } catch {}
        }
      }
    });
  }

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
    return typeof window.Peer === 'function';
  }

  function isActive() {
    return mode !== null && peer !== null;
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
      peerCount: isHost() ? guestConns.size + 1 : (hostConn && hostConn.open ? lobbyPlayers.length || 2 : 0),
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

  function sendTo(conn, msg) {
    if (conn && conn.open) {
      try { conn.send(msg); } catch (e) { console.warn('[PeerSync send]', e); }
    }
  }

  function broadcastAll(msg, excludePeerId = null) {
    if (isHost()) {
      for (const [pid, conn] of guestConns.entries()) {
        if (pid !== excludePeerId) sendTo(conn, msg);
      }
    } else if (hostConn) {
      sendTo(hostConn, msg);
    }
  }

  function broadcastLobby() {
    if (!isHost()) return;
    const msg = { type: 'lobby_update', roomCode, players: lobbyPlayers };
    broadcastAll(msg);
    emit('lobby_update', { roomCode, players: lobbyPlayers.slice() });
  }

  function handleMessage(senderPeerId, msg) {
    if (!msg || !msg.type) return;

    if (isHost()) {
      if (msg.type === 'join_req') {
        if (matchStarted) {
          sendTo(guestConns.get(senderPeerId), { type: 'error', message: 'This match has already started.' });
          return;
        }
        if (lobbyPlayers.length >= 5) {
          sendTo(guestConns.get(senderPeerId), { type: 'error', message: 'Room is full (5/5 players).' });
          return;
        }
        const existing = lobbyPlayers.find((p) => p.peerId === senderPeerId);
        const hero = msg.hero || {};
        if (existing) {
          Object.assign(existing, { name: hero.name, race: hero.race, classId: hero.classId, color: hero.color });
        } else {
          lobbyPlayers.push({
            peerId: senderPeerId,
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
        const p = lobbyPlayers.find((x) => x.peerId === senderPeerId);
        if (p && !matchStarted && msg.hero) {
          p.name = String(msg.hero.name || p.name).slice(0, 18);
          p.race = msg.hero.race || p.race;
          p.classId = msg.hero.classId || p.classId;
          p.color = msg.hero.color || p.color;
          broadcastLobby();
        }
      } else if (msg.type === 'state_sync') {
        if (typeof msg.seq === 'number' && msg.seq <= seq) return;
        seq = msg.seq || (seq + 1);
        // Relay authoritative state to all OTHER guests
        broadcastAll({ type: 'state_sync', seq, state: msg.state, duel: msg.duel || null, fromPeerId: senderPeerId }, senderPeerId);
        emit('state_sync', { seq, state: msg.state, duel: msg.duel || null });
      }
      return;
    }

    // Guest message handling
    if (msg.type === 'error') {
      emit('error', { message: msg.message || 'Connection error.' });
    } else if (msg.type === 'lobby_update') {
      roomCode = msg.roomCode || roomCode;
      lobbyPlayers = Array.isArray(msg.players) ? msg.players : [];
      emit('lobby_update', { roomCode, players: lobbyPlayers.slice() });
    } else if (msg.type === 'game_start') {
      matchStarted = true;
      seq = msg.seq || 1;
      lobbyPlayers = Array.isArray(msg.players) ? msg.players : lobbyPlayers;
      const mine = lobbyPlayers.find((p) => p.peerId === peer.id);
      if (mine && mine.heroUid) localHeroUid = mine.heroUid;
      emit('game_start', { seq, state: msg.state, players: lobbyPlayers.slice(), localHeroUid });
    } else if (msg.type === 'state_sync') {
      if (typeof msg.seq === 'number' && msg.seq <= seq) return;
      seq = msg.seq || (seq + 1);
      emit('state_sync', { seq, state: msg.state, duel: msg.duel || null });
    }
  }

  function hostRoom(heroDraft, _attempt = 0) {
    return new Promise((resolve, reject) => {
      if (!isAvailable()) {
        reject(new Error('Online library (PeerJS) did not load. Check your internet connection.'));
        return;
      }
      leaveRoom();
      const code = generateCode();
      mode = 'host';
      roomCode = code;
      matchStarted = false;
      seq = 0;

      const p = new window.Peer(`${PEER_PREFIX}${code}`, PEER_OPTIONS);
      peer = p;
      let settled = false;

      p.on('open', (id) => {
        if (peer !== p || p.destroyed) return;
        setSignalStatus('online');
        requestWakeLock();
        if (!settled) {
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
          emit('lobby_update', { roomCode: code, players: lobbyPlayers.slice() });
        }
      });

      p.on('disconnected', () => {
        if (peer === p && !p.destroyed) {
          setSignalStatus('reconnecting');
          setTimeout(() => {
            if (peer === p && !p.destroyed && p.disconnected) {
              try { p.reconnect(); } catch {}
            }
          }, 800);
        }
      });

      p.on('connection', (conn) => {
        guestConns.set(conn.peer, conn);
        conn.on('data', (data) => handleMessage(conn.peer, data));
        conn.on('close', () => {
          guestConns.delete(conn.peer);
          if (!matchStarted) {
            lobbyPlayers = lobbyPlayers.filter((x) => x.peerId !== conn.peer);
            broadcastLobby();
          } else {
            emit('peer_left', { peerId: conn.peer });
          }
        });
        conn.on('error', () => {});
      });

      p.on('error', (err) => {
        if (!settled) {
          settled = true;
          leaveRoom();
          if (err?.type === 'unavailable-id' && _attempt < 3) {
            hostRoom(heroDraft, _attempt + 1).then(resolve, reject);
            return;
          }
          reject(new Error(err?.message || 'Could not create online room. Try again.'));
        } else {
          emit('error', { message: err?.message || 'Network error.' });
        }
      });
    });
  }

  function joinRoom(codeRaw, heroDraft, onStatus = null) {
    return new Promise((resolve, reject) => {
      if (!isAvailable()) {
        reject(new Error('Online library (PeerJS) did not load. Check your internet connection.'));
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
      mode = 'guest';
      roomCode = code;
      matchStarted = false;
      seq = 0;
      setSignalStatus('connecting');
      if (onStatus) onStatus(`Connecting to signaling server…`);

      const p = new window.Peer(PEER_OPTIONS);
      peer = p;
      let settled = false;
      let timeout = null;
      let unavailableRetries = 0;
      const MAX_UNAVAILABLE_RETRIES = 4;
      let connectToHost = null;

      const cleanupTimeout = () => {
        if (timeout) { clearTimeout(timeout); timeout = null; }
      };

      const fail = (message) => {
        cleanupTimeout();
        if (!settled) {
          settled = true;
          leaveRoom();
          reject(new Error(message));
        }
      };

      connectToHost = () => {
        if (peer !== p || p.destroyed || settled) return;
        if (onStatus) onStatus(unavailableRetries > 0 ? `Searching for room "${code}"… (retry ${unavailableRetries}/${MAX_UNAVAILABLE_RETRIES})` : `Joining room "${code}"…`);
        const conn = p.connect(`${PEER_PREFIX}${code}`, { reliable: true, serialization: 'json' });
        hostConn = conn;
        let lastIceState = '';
        const watchIce = () => {
          const pc = conn.peerConnection;
          if (!pc) return;
          pc.addEventListener('iceconnectionstatechange', () => {
            lastIceState = pc.iceConnectionState || '';
            if (!settled && onStatus) {
              if (lastIceState === 'checking') onStatus(`Connecting to room "${code}"… (relaying via ICE)`);
              else if (lastIceState === 'connected' || lastIceState === 'completed') onStatus(`Opening room "${code}" channel…`);
              else if (lastIceState === 'failed') onStatus(`Direct/relay connection failed — retrying…`);
            }
          });
        };
        setTimeout(watchIce, 50);
        cleanupTimeout();
        timeout = setTimeout(() => {
          const iceNote = lastIceState ? ` [ICE: ${lastIceState}]` : '';
          fail(`Connection to room "${code}" timed out${iceNote}. Try toggling Wi-Fi off/on, disabling VPN/Private Relay, or hosting from another device.`);
        }, 25000);

        conn.on('open', () => {
          cleanupTimeout();
          if (settled) return;
          settled = true;
          setSignalStatus('online');
          sendTo(conn, { type: 'join_req', hero: heroDraft });
          resolve({ roomCode: code, peerId: p.id });
        });
        conn.on('data', (data) => handleMessage(conn.peer, data));
        conn.on('close', () => {
          emit('disconnected', { message: 'Disconnected from host.' });
        });
        conn.on('error', (err) => {
          if (!settled) fail(err?.message || 'Failed to connect to room.');
        });
      };

      p.on('open', () => {
        if (peer !== p || p.destroyed) return;
        setSignalStatus('online');
        connectToHost();
      });

      p.on('disconnected', () => {
        if (peer === p && !p.destroyed) {
          setSignalStatus('reconnecting');
          try { p.reconnect(); } catch {}
        }
      });

      p.on('error', (err) => {
        if (!settled) {
          if (err?.type === 'peer-unavailable') {
            if (unavailableRetries < MAX_UNAVAILABLE_RETRIES && peer === p && !p.destroyed) {
              unavailableRetries += 1;
              cleanupTimeout();
              if (onStatus) onStatus(`Room "${code}" not visible yet — retrying (${unavailableRetries}/${MAX_UNAVAILABLE_RETRIES})…`);
              setTimeout(() => {
                if (peer === p && !p.destroyed && !settled) connectToHost();
              }, 1500);
              return;
            }
            fail(`Room "${code}" could not be found. Make sure the host's phone is showing "Room Live", keep its screen awake & on Emberfall, and double-check the code.`);
          } else {
            fail(err?.message || 'Connection failed.');
          }
        } else {
          emit('error', { message: err?.message || 'Network error.' });
        }
      });
    });
  }

  function updateLocalHeroDraft(heroDraft) {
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
    } else if (hostConn) {
      sendTo(hostConn, { type: 'update_hero', hero: heroDraft });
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
    broadcastAll({ type: 'game_start', seq, state: stateSnapshot, players: lobbyPlayers });
  }

  function broadcastState(stateSnapshot, duelSnapshot = null) {
    if (!isActive() || !matchStarted) return;
    seq += 1;
    broadcastAll({ type: 'state_sync', seq, state: stateSnapshot, duel: duelSnapshot || null });
  }

  function leaveRoom() {
    releaseWakeLock();
    if (hostConn) { try { hostConn.close(); } catch {} hostConn = null; }
    for (const conn of guestConns.values()) { try { conn.close(); } catch {} }
    guestConns.clear();
    if (peer) { try { peer.destroy(); } catch {} peer = null; }
    mode = null;
    roomCode = null;
    lobbyPlayers = [];
    localHeroUid = null;
    matchStarted = false;
    seq = 0;
    signalStatus = 'offline';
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
