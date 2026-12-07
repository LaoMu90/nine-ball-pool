/**
 * NineBall Pool — Firebase Google Authentication & 3G/4G Cloud Firestore Online Engine
 * Designed specifically for mobile 3G/4G/5G networks (immune to CGNAT/Symmetric NAT):
 *  - Google Sign-In (Popup + automatic mobile Redirect fallback)
 *  - Player profiles & Win/Loss persistence in `users/{uid}`
 *  - Public room discovery + Private 5-char code / QR rooms in `rooms/{roomCode}`
 *  - Low-bandwidth authoritative shot broadcast + settled board reconciliation
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class FirebaseOnlineManager {
    constructor(handlers = {}) {
      this.handlers = handlers;
      this.cfg = NineBall.CONFIG.NETWORK;

      this.app = null;
      this.auth = null;
      this.db = null;
      this.ready = false;

      this.user = null;
      this.profile = null;

      // Active room state
      this.role = null; // 'fb_host' | 'fb_client' | null
      this.mySlot = 1;  // 1..6
      this.roomCode = '';
      this.roomRef = null;
      this.roomUnsub = null;
      this.secretUnsub = null;
      this.publicRoomsUnsub = null;
      this.roomData = null;

      // Deduplication counters
      this._lastHandledGuestActionSeq = 0;
      this._lastHandledShotSeq = 0;
      this._lastHandledBoardSeq = 0;
      this._localGuestActionSeq = 0;
      this._localShotSeq = 0;
      this._localBoardSeq = 0;
      this._lastAimWriteTs = 0;
      this._peerJoinedNotified = false;
    }

    /** Initialize Firebase SDK if configured */
    init() {
      if (typeof global.firebase === 'undefined') {
        this._notifyStatus('error', 'Không tải được Firebase SDK. Kiểm tra kết nối mạng.');
        return false;
      }

      const fbConfig = NineBall.getFirebaseConfig();
      if (!NineBall.isFirebaseConfigured(fbConfig)) {
        this.ready = false;
        if (this.handlers.onConfigMissing) this.handlers.onConfigMissing();
        return false;
      }

      try {
        if (global.firebase.apps && global.firebase.apps.length > 0) {
          this.app = global.firebase.apps[0];
        } else {
          this.app = global.firebase.initializeApp(fbConfig);
        }
        this.auth = global.firebase.auth();
        this.db = global.firebase.firestore();
        this.ready = true;

        // Handle mobile redirect sign-in result if returning from Google OAuth
        this.auth.getRedirectResult().catch((err) => {
          if (err && err.code) {
            this._notifyStatus('error', this._friendlyAuthError(err));
          }
        });

        // Observe auth state
        this.auth.onAuthStateChanged(async (user) => {
          this.user = user || null;
          if (user) {
            await this._syncUserProfile(user);
          } else {
            this.profile = null;
          }
          if (this.handlers.onAuthChange) {
            this.handlers.onAuthChange(this.user, this.profile);
          }
        });

        return true;
      } catch (err) {
        this.ready = false;
        this._notifyStatus('error', 'Lỗi khởi tạo Firebase: ' + (err.message || err));
        return false;
      }
    }

    async _syncUserProfile(user) {
      if (!this.db || !user) return;
      const ref = this.db.collection('users').doc(user.uid);
      const displayName = (user.displayName || 'Cơ thủ 9-Ball').slice(0, 80);
      const photoURL = (user.photoURL || '').slice(0, 500);
      const serverTs = global.firebase.firestore.FieldValue.serverTimestamp();

      try {
        const snap = await ref.get();
        if (!snap.exists) {
          const initial = {
            uid: user.uid,
            displayName,
            photoURL,
            wins: 0,
            losses: 0,
            gamesPlayed: 0,
            updatedAt: serverTs,
          };
          await ref.set(initial);
          this.profile = { ...initial, wins: 0, losses: 0, gamesPlayed: 0 };
        } else {
          const data = snap.data() || {};
          await ref.update({
            displayName,
            photoURL,
            updatedAt: serverTs,
          });
          this.profile = {
            uid: user.uid,
            displayName,
            photoURL,
            wins: Number(data.wins) || 0,
            losses: Number(data.losses) || 0,
            gamesPlayed: Number(data.gamesPlayed) || 0,
          };
        }
      } catch (_) {
        // Fallback local profile if Firestore rules/network temporarily unavailable
        this.profile = {
          uid: user.uid,
          displayName,
          photoURL,
          wins: 0,
          losses: 0,
          gamesPlayed: 0,
        };
      }
    }

    async signInWithGoogle() {
      if (!this.ready || !this.auth) {
        const ok = this.init();
        if (!ok) {
          this._notifyStatus('error', 'Chưa cấu hình Firebase! Hãy dán firebaseConfig vào cài đặt.');
          return;
        }
      }

      const provider = new global.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });

      try {
        await this.auth.signInWithPopup(provider);
      } catch (err) {
        const code = err && err.code;
        if (
          code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment'
        ) {
          // Seamless fallback for iOS/Android in-app browsers
          await this.auth.signInWithRedirect(provider);
          return;
        }
        if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
          this._notifyStatus('error', this._friendlyAuthError(err));
        }
      }
    }

    async signOut() {
      await this.leaveRoom();
      this.unsubscribePublicRooms();
      if (this.auth) {
        await this.auth.signOut();
      }
    }

    async recordMatchResult(didWin) {
      if (!this.db || !this.user) return;
      const ref = this.db.collection('users').doc(this.user.uid);
      const inc = global.firebase.firestore.FieldValue.increment(1);
      const serverTs = global.firebase.firestore.FieldValue.serverTimestamp();

      try {
        const updateData = {
          gamesPlayed: inc,
          updatedAt: serverTs,
        };
        if (didWin) updateData.wins = inc;
        else updateData.losses = inc;
        await ref.update(updateData);

        if (this.profile) {
          this.profile.gamesPlayed += 1;
          if (didWin) this.profile.wins += 1;
          else this.profile.losses += 1;
          if (this.handlers.onAuthChange) {
            this.handlers.onAuthChange(this.user, this.profile);
          }
        }
      } catch (_) {}
    }

    // ==================== PUBLIC ROOMS DISCOVERY ====================

    subscribePublicRooms(onList) {
      this.unsubscribePublicRooms();
      if (!this.db || !this.user) return;

      const q = this.db
        .collection('rooms')
        .where('isPublic', '==', true)
        .where('status', '==', 'waiting')
        .limit(15);

      this.publicRoomsUnsub = q.onSnapshot(
        (snap) => {
          const list = [];
          snap.forEach((doc) => {
            const d = doc.data();
            if (!d || d.hostUid === this.user.uid) return;
            list.push({ id: doc.id, ...d });
          });
          // Sort newest first client-side (avoids requiring a manual Firestore composite index)
          list.sort((a, b) => {
            const ta = a.updatedAt && a.updatedAt.toMillis ? a.updatedAt.toMillis() : 0;
            const tb = b.updatedAt && b.updatedAt.toMillis ? b.updatedAt.toMillis() : 0;
            return tb - ta;
          });
          onList(list);
        },
        () => {
          onList([]);
        }
      );
    }

    unsubscribePublicRooms() {
      if (this.publicRoomsUnsub) {
        this.publicRoomsUnsub();
        this.publicRoomsUnsub = null;
      }
    }

    // ==================== ROOM CREATION & JOINING ====================

    generateRoomCode() {
      const chars = this.cfg.CODE_CHARS;
      let code = '';
      for (let i = 0; i < this.cfg.CODE_LENGTH; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      return code;
    }

    getOnlineJoinUrl(roomCode) {
      if (global.location && /^https?:/.test(global.location.protocol)) {
        const base = `${global.location.origin}${global.location.pathname}`;
        return `${base}?online=${encodeURIComponent(roomCode)}`;
      }
      return roomCode;
    }

    async createOnlineRoom(isPublic, initialBoardState, aimAssist = true, gameType = '9ball', maxPlayers = 2) {
      if (!this.ready || !this.user || !this.db) {
        this._notifyStatus('error', 'Vui lòng đăng nhập Google trước khi tạo phòng Online.');
        return null;
      }

      await this.leaveRoom();
      this._resetSeqCounters();
      const serverTs = global.firebase.firestore.FieldValue.serverTimestamp();
      const safeType = gameType === 'card15' ? 'card15' : '9ball';
      const safeMax = safeType === 'card15' ? Math.max(2, Math.min(6, Number(maxPlayers) || 4)) : 2;

      // Try up to 4 times for unique room code (strictly unused doc IDs for clean create rule)
      let code = '';
      let ref = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        const candidate = this.generateRoomCode();
        const candRef = this.db.collection('rooms').doc(candidate);
        const snap = await candRef.get();
        if (!snap.exists) {
          code = candidate;
          ref = candRef;
          break;
        }
      }

      if (!ref) {
        this._notifyStatus('error', 'Không tạo được mã phòng. Vui lòng thử lại.');
        return null;
      }

      const hostName = (this.user.displayName || 'Host').slice(0, 80);
      const hostPhoto = (this.user.photoURL || '').slice(0, 500);

      this._localBoardSeq = 1;
      const roomDoc = {
        code,
        isPublic: Boolean(isPublic),
        aimAssist: Boolean(aimAssist),
        gameType: safeType,
        maxPlayers: safeMax,
        status: 'waiting',
        hostUid: this.user.uid,
        hostName,
        hostPhoto,
        guestUid: null,
        guestName: null,
        guestPhoto: null,
        players: [{ slot: 1, uid: this.user.uid, name: hostName, photo: hostPhoto }],
        playerUids: [this.user.uid],
        createdAt: serverTs,
        updatedAt: serverTs,
        aim: null,
        guestAction: null,
        activeShot: null,
        boardState: {
          ...initialBoardState,
          stateSeq: this._localBoardSeq,
          settledShotSeq: 0,
        },
      };

      try {
        await ref.set(roomDoc);
      } catch (err) {
        this._notifyStatus('error', 'Không tạo được phòng Firestore: ' + this._friendlyFirestoreError(err));
        return null;
      }

      this.role = 'fb_host';
      this.mySlot = 1;
      this.roomCode = code;
      this.roomRef = ref;
      this._peerJoinedNotified = false;
      this._subscribeRoom(ref);
      if (safeType === 'card15') {
        this._subscribeMySecretCard(ref);
      }

      if (this.handlers.onRoomCreated) {
        this.handlers.onRoomCreated(code, this.getOnlineJoinUrl(code), roomDoc);
      }
      return code;
    }

    async joinOnlineRoom(rawCode) {
      if (!this.ready || !this.user || !this.db) {
        this._notifyStatus('error', 'Vui lòng đăng nhập Google trước khi vào phòng Online.');
        return false;
      }

      const code = String(rawCode || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      if (code.length < 4 || code.length > 6) {
        this._notifyStatus('error', 'Mã phòng không hợp lệ (4–6 ký tự).');
        return false;
      }

      await this.leaveRoom();
      this._resetSeqCounters();

      const ref = this.db.collection('rooms').doc(code);
      const serverTs = global.firebase.firestore.FieldValue.serverTimestamp();
      const myName = (this.user.displayName || 'Khách').slice(0, 80);
      const myPhoto = (this.user.photoURL || '').slice(0, 500);
      let assignedSlot = 2;
      let joinedRoomType = '9ball';
      let startedImmediately = true;
      let joinedRoomSnapshot = null;

      try {
        await this.db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) {
            throw new Error('NOT_FOUND');
          }
          const data = snap.data();
          if (data.hostUid === this.user.uid) {
            throw new Error('SELF_JOIN');
          }
          if (data.status !== 'waiting') {
            throw new Error('ROOM_FULL');
          }

          const maxP = Number(data.maxPlayers) || 2;
          joinedRoomType = data.gameType === 'card15' ? 'card15' : '9ball';
          const existingPlayers = Array.isArray(data.players)
            ? data.players.slice()
            : [{ slot: 1, uid: data.hostUid, name: data.hostName, photo: data.hostPhoto || '' }];
          const existingUids = Array.isArray(data.playerUids) ? data.playerUids.slice() : [data.hostUid];

          if (existingUids.includes(this.user.uid)) {
            throw new Error('ALREADY_IN');
          }
          if (existingUids.length >= maxP) {
            throw new Error('ROOM_FULL');
          }

          assignedSlot = existingPlayers.length + 1;
          const nextPlayers = [...existingPlayers, { slot: assignedSlot, uid: this.user.uid, name: myName, photo: myPhoto }];
          const nextUids = [...existingUids, this.user.uid];

          // 2-player rooms start immediately on join; 3-6 player rooms wait in lobby until Host clicks Start (or full)
          const shouldStart = maxP === 2;
          startedImmediately = shouldStart;

          const updatePayload = {
            players: nextPlayers,
            playerUids: nextUids,
            status: shouldStart ? 'playing' : 'waiting',
            updatedAt: serverTs,
          };

          // Populate guestUid/Name/Photo when first non-host player joins
          if (!data.guestUid) {
            updatePayload.guestUid = this.user.uid;
            updatePayload.guestName = myName;
            updatePayload.guestPhoto = myPhoto;
          }

          tx.update(ref, updatePayload);
          joinedRoomSnapshot = { ...data, ...updatePayload };
        });
      } catch (err) {
        const m = err && err.message;
        if (m === 'NOT_FOUND') {
          this._notifyStatus('error', `Không tìm thấy phòng "${code}".`);
        } else if (m === 'SELF_JOIN') {
          this._notifyStatus('error', 'Bạn không thể tự vào phòng do chính mình tạo!');
        } else if (m === 'ALREADY_IN') {
          this._notifyStatus('error', 'Bạn đã ở trong phòng này rồi!');
        } else if (m === 'ROOM_FULL') {
          this._notifyStatus('error', `Phòng "${code}" đã đầy hoặc đã bắt đầu!`);
        } else {
          this._notifyStatus('error', 'Lỗi vào phòng: ' + this._friendlyFirestoreError(err));
        }
        return false;
      }

      this.role = 'fb_client';
      this.mySlot = assignedSlot;
      this.roomCode = code;
      this.roomRef = ref;
      this.roomData = joinedRoomSnapshot;
      this._peerJoinedNotified = startedImmediately;
      this._subscribeRoom(ref);
      if (joinedRoomType === 'card15') {
        this._subscribeMySecretCard(ref);
      }

      if (startedImmediately && this.handlers.onMatchConnected) {
        this.handlers.onMatchConnected('fb_client', code, joinedRoomSnapshot);
      } else if (!startedImmediately && this.handlers.onGuestWaitingRoom) {
        this.handlers.onGuestWaitingRoom(code, joinedRoomSnapshot);
      }
      return true;
    }

    /** Host writes strictly private secret cards into rooms/{code}/secrets/{uid} */
    async hostDealSecretCards(cardsList, roundSeq) {
      if (this.role !== 'fb_host' || !this.roomRef || !this.db) return;
      const batch = this.db.batch();
      const serverTs = global.firebase.firestore.FieldValue.serverTimestamp();
      for (const item of cardsList) {
        if (!item.uid) continue;
        const secretRef = this.roomRef.collection('secrets').doc(item.uid);
        batch.set(secretRef, {
          uid: item.uid,
          slot: item.slot,
          rank: item.rank,
          suit: item.suit,
          value: item.value,
          roundSeq,
          updatedAt: serverTs,
        });
      }
      await batch.commit();
    }

    _subscribeMySecretCard(roomRef) {
      if (this.secretUnsub) {
        this.secretUnsub();
        this.secretUnsub = null;
      }
      if (!this.user) return;
      const mySecretRef = roomRef.collection('secrets').doc(this.user.uid);
      this.secretUnsub = mySecretRef.onSnapshot(
        (snap) => {
          if (!snap.exists) return;
          const card = snap.data();
          if (card && this.handlers.onMySecretCard) {
            this.handlers.onMySecretCard({
              ...card,
              red: card.suit === '♥' || card.suit === '♦',
            });
          }
        },
        () => {}
      );
    }

    _subscribeRoom(ref) {
      if (this.roomUnsub) {
        this.roomUnsub();
        this.roomUnsub = null;
      }

      this.roomUnsub = ref.onSnapshot(
        (snap) => {
          if (!snap.exists) {
            if (this.role) {
              this._handleRemoteClosed();
            }
            return;
          }

          const data = snap.data();
          this.roomData = data;

          if (data.status === 'closed') {
            this._handleRemoteClosed();
            return;
          }

          // Detect match start transition (Host on 2P auto-start, or Guest when Host clicks Start on 3-6P)
          const hasEnoughPlayers =
            (Array.isArray(data.playerUids) && data.playerUids.length >= 2) || Boolean(data.guestUid);

          if (!this._peerJoinedNotified && hasEnoughPlayers && data.status === 'playing') {
            this._peerJoinedNotified = true;
            if (this.handlers.onMatchConnected) {
              this.handlers.onMatchConnected(this.role, this.roomCode, data);
            }
          }

          if (this.handlers.onRoomMeta) {
            this.handlers.onRoomMeta(data);
          }

          // Live aiming update from any OTHER player
          if (data.aim && typeof data.aim.angle === 'number') {
            if (data.aim.by !== this.mySlot && this.handlers.onRemoteAim) {
              this.handlers.onRemoteAim(data.aim);
            }
          }

          // HOST: process Guest actions (PLACE_CUE / SHOOT / REMATCH)
          if (this.role === 'fb_host' && data.guestAction && data.guestAction.seq > this._lastHandledGuestActionSeq) {
            this._lastHandledGuestActionSeq = data.guestAction.seq;
            if (this.handlers.onGuestAction) {
              this.handlers.onGuestAction(data.guestAction);
            }
          }

          // CLIENT: process authoritative shot broadcast & settled board states from Host
          if (this.role === 'fb_client') {
            if (data.activeShot && data.activeShot.seq > this._lastHandledShotSeq) {
              this._lastHandledShotSeq = data.activeShot.seq;
              if (this.handlers.onAuthoritativeShot) {
                this.handlers.onAuthoritativeShot(data.activeShot);
              }
            }

            if (data.boardState && data.boardState.stateSeq > this._lastHandledBoardSeq) {
              this._lastHandledBoardSeq = data.boardState.stateSeq;
              if (this.handlers.onAuthoritativeBoardState) {
                this.handlers.onAuthoritativeBoardState(data.boardState);
              }
            }
          }
        },
        (err) => {
          this._notifyStatus('error', 'Mất đồng bộ Firestore: ' + this._friendlyFirestoreError(err));
        }
      );
    }

    _handleRemoteClosed() {
      this._cleanupRoomListener();
      if (this.handlers.onRoomClosed) {
        this.handlers.onRoomClosed();
      }
    }

    // ==================== GAMEPLAY SYNC WRITES (LOW BANDWIDTH FOR 3G/4G) ====================

    _normAngle(rad) {
      let a = Number(rad) || 0;
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      return Math.round(a * 10000) / 10000;
    }

    publishAim(playerNum, angle, power, spinX, spinY) {
      if (!this.roomRef || !this.isConnected()) return;
      const now = performance.now();
      // Throttled to ~4.5Hz to stay ultra-light on 3G/4G & Firebase free tier
      if (now - this._lastAimWriteTs < 220) return;
      this._lastAimWriteTs = now;

      this.roomRef
        .update({
          aim: {
            by: playerNum,
            angle: this._normAngle(angle),
            power: Math.round(Math.max(0, Math.min(1, power)) * 100) / 100,
            spinX: Math.round(Math.max(-1, Math.min(1, spinX)) * 100) / 100,
            spinY: Math.round(Math.max(-1, Math.min(1, spinY)) * 100) / 100,
            ts: Date.now(),
          },
          updatedAt: global.firebase.firestore.FieldValue.serverTimestamp(),
        })
        .catch(() => {});
    }

    hostBroadcastShot({ shooter, angle, power, spinX, spinY, cuePos }) {
      if (this.role !== 'fb_host' || !this.roomRef) return 0;
      this._localShotSeq += 1;
      const seq = this._localShotSeq;

      this.roomRef
        .update({
          activeShot: {
            seq,
            shooter,
            angle: this._normAngle(angle),
            power: Math.round(Math.max(0, Math.min(1, power)) * 1000) / 1000,
            spinX: Math.round(Math.max(-1, Math.min(1, spinX)) * 100) / 100,
            spinY: Math.round(Math.max(-1, Math.min(1, spinY)) * 100) / 100,
            cuePos: {
              x: Math.round(cuePos.x * 1000) / 1000,
              y: Math.round(cuePos.y * 1000) / 1000,
            },
            ts: Date.now(),
          },
          updatedAt: global.firebase.firestore.FieldValue.serverTimestamp(),
        })
        .catch(() => {});
      return seq;
    }

    hostPublishBoardState(boardState, statusOverride = null) {
      if (this.role !== 'fb_host' || !this.roomRef) return;
      this._localBoardSeq += 1;

      const payload = {
        boardState: {
          ...boardState,
          stateSeq: this._localBoardSeq,
          settledShotSeq: this._localShotSeq,
        },
        updatedAt: global.firebase.firestore.FieldValue.serverTimestamp(),
      };
      if (statusOverride) {
        payload.status = statusOverride;
      }

      this.roomRef.update(payload).catch(() => {});
    }

    guestSendAction(action) {
      if (this.role !== 'fb_client' || !this.roomRef) return;
      this._localGuestActionSeq += 1;

      const sanitized = { ...action };
      if (typeof sanitized.angle === 'number') sanitized.angle = this._normAngle(sanitized.angle);
      if (typeof sanitized.power === 'number') {
        sanitized.power = Math.round(Math.max(0, Math.min(1, sanitized.power)) * 1000) / 1000;
      }
      if (typeof sanitized.spinX === 'number') {
        sanitized.spinX = Math.round(Math.max(-1, Math.min(1, sanitized.spinX)) * 100) / 100;
      }
      if (typeof sanitized.spinY === 'number') {
        sanitized.spinY = Math.round(Math.max(-1, Math.min(1, sanitized.spinY)) * 100) / 100;
      }

      this.roomRef
        .update({
          guestAction: {
            ...sanitized,
            fromSlot: this.mySlot,
            fromUid: this.user ? this.user.uid : '',
            seq: this._localGuestActionSeq,
            ts: Date.now(),
          },
          updatedAt: global.firebase.firestore.FieldValue.serverTimestamp(),
        })
        .catch(() => {});
    }

    isConnected() {
      const hasPlayers =
        this.roomData &&
        ((Array.isArray(this.roomData.playerUids) && this.roomData.playerUids.length >= 2) ||
          Boolean(this.roomData.guestUid));
      return Boolean(
        this.roomRef &&
          this.roomData &&
          (this.roomData.status === 'playing' || this.roomData.status === 'finished') &&
          hasPlayers
      );
    }

    async leaveRoom() {
      const ref = this.roomRef;
      const role = this.role;
      const data = this.roomData;
      this._cleanupRoomListener();

      if (ref && this.user) {
        try {
          if (role === 'fb_host' && data && data.status === 'waiting') {
            await ref.delete();
          } else if (role === 'fb_host' || role === 'fb_client') {
            await ref.update({
              status: 'closed',
              updatedAt: global.firebase.firestore.FieldValue.serverTimestamp(),
            });
          }
        } catch (_) {}
      }
    }

    _cleanupRoomListener() {
      if (this.roomUnsub) {
        this.roomUnsub();
        this.roomUnsub = null;
      }
      if (this.secretUnsub) {
        this.secretUnsub();
        this.secretUnsub = null;
      }
      this.role = null;
      this.mySlot = 1;
      this.roomCode = '';
      this.roomRef = null;
      this.roomData = null;
      this._peerJoinedNotified = false;
    }

    _resetSeqCounters() {
      this._lastHandledGuestActionSeq = 0;
      this._lastHandledShotSeq = 0;
      this._lastHandledBoardSeq = 0;
      this._localGuestActionSeq = 0;
      this._localShotSeq = 0;
      this._localBoardSeq = 0;
    }

    _notifyStatus(type, msg) {
      if (this.handlers.onStatus) this.handlers.onStatus(type, msg);
    }

    _friendlyAuthError(err) {
      const code = err && err.code;
      if (code === 'auth/unauthorized-domain') {
        const host = (global.location && global.location.hostname) || 'domain-cua-ban';
        return `Domain "${host}" chưa được cấp phép! Hãy vào Firebase Console → Authentication → Settings → Authorized domains và thêm "${host}".`;
      }
      if (code === 'auth/network-request-failed') {
        return 'Lỗi mạng khi đăng nhập Google. Kiểm tra 3G/4G/Wi-Fi.';
      }
      return `Lỗi đăng nhập Google (${code || err.message}).`;
    }

    _friendlyFirestoreError(err) {
      const code = err && err.code;
      if (code === 'permission-denied') {
        return 'Không có quyền truy cập Firestore. Hãy kiểm tra lại firestore.rules đã Publish chưa!';
      }
      if (code === 'unavailable') {
        return 'Không kết nối được máy chủ Firebase (kiểm tra 3G/4G).';
      }
      return err.message || code || 'unknown';
    }
  }

  NineBall.FirebaseOnlineManager = FirebaseOnlineManager;
})(window);
