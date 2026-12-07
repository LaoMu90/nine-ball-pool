/**
 * NineBall Pool — Main Game Controller & Fixed-Timestep Loop
 * Orchestrates Box2D Physics, WPA 9-Ball Rules, Responsive Canvas Renderer,
 * Web Audio, Touch Controls, and Authoritative Host-Client PeerJS WebRTC Sync.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class GameApp {
    constructor() {
      this.cfg = NineBall.CONFIG;
      this.audio = new NineBall.SoundEngine();
      this.physics = new NineBall.PhysicsEngine();
      this.rules = new NineBall.RulesEngine(this.physics);

      this._grabDom();
      this.renderer = new NineBall.TableRenderer(this.dom.canvas, this.physics);

      // Game session state
      this.mode = 'local'; // 'local' | 'host' | 'client'
      this.matchStarted = false;
      this.scores = { 1: 0, 2: 0 };
      this.aimAngle = -Math.PI / 2; // Pointing up toward rack
      this.power = 0;
      this.spinX = 0; // Cue tip horizontal offset [-0.85..+0.85] (- Left / + Right English)
      this.spinY = 0; // Cue tip vertical offset   [-0.85..+0.85] (+ Follow/Cule / - Draw/Trô)
      this.aimAssist = true; // Host room setting: show aiming guide / ghost ball or Pro Mode (hidden)
      this.lastShotCuePos = null;

      // Ball-in-Hand drag state
      this.draggingCueBall = false;
      this.dragPreviewPos = null;
      this.dragValid = true;

      // Network sync timers
      this.lastStateSyncTs = 0;
      this.lastAimSyncTs = 0;
      this.bannerTimer = null;

      // Client smooth interpolation & Firebase 3G/4G online sync state
      this.clientTargetBalls = null;
      this.clientIsMoving = false;
      this.fbClientAwaitingSettle = false;
      this.fbLastRecordedGameTs = 0;
      this.fbPendingOnlineJoinCode = null;
      this.fbRoomMeta = null;

      // Setup PeerJS Network Manager (LAN / Wi-Fi P2P)
      this.net = new NineBall.NetworkManager({
        onStatusChange: (status, msg) => this._onNetStatusChange(status, msg),
        onRoomReady: (code, joinUrl) => this._onHostRoomReady(code, joinUrl),
        onPeerConnected: (role) => this._onPeerConnected(role),
        onPeerDisconnected: () => this._onPeerDisconnected(),
        onMessage: (msg) => this._onNetMessage(msg),
        onPing: (ms) => this._updatePingBadge(ms),
      });

      // Setup Firebase Online Manager (Google Auth + Firestore 3G/4G)
      this.fb = new NineBall.FirebaseOnlineManager({
        onConfigMissing: () => this._onFbConfigMissing(),
        onAuthChange: (user, profile) => this._onFbAuthChange(user, profile),
        onStatus: (type, msg) => this._onFbStatus(type, msg),
        onRoomCreated: (code, joinUrl) => this._onFbRoomCreated(code, joinUrl),
        onMatchConnected: (role, code, meta) => this._onFbMatchConnected(role, code, meta),
        onRoomMeta: (meta) => this._onFbRoomMeta(meta),
        onRemoteAim: (aim) => this._onFbRemoteAim(aim),
        onGuestAction: (action) => this._onFbGuestAction(action),
        onAuthoritativeShot: (shot) => this._onFbAuthoritativeShot(shot),
        onAuthoritativeBoardState: (board) => this._onFbAuthoritativeBoardState(board),
        onRoomClosed: () => this._onFbRoomClosed(),
      });

      // Setup Input Controller
      this.controls = new NineBall.InputController({
        canvas: this.dom.canvas,
        renderer: this.renderer,
        physics: this.physics,
        powerTrack: this.dom.powerTrack,
        powerFill: this.dom.powerFill,
        powerThumb: this.dom.powerThumb,
        powerLabel: this.dom.powerLabel,
        fineSlider: this.dom.fineSlider,
        fineLeftBtn: this.dom.btnFineLeft,
        fineRightBtn: this.dom.btnFineRight,
        spinPad: this.dom.spinPad,
        callbacks: {
          onUserInteract: () => this.audio.unlock(),
          getControlState: () => ({
            canControl: this.canLocalControl(),
            isMoving: this.isTableMoving(),
            phase: this.rules.phase,
            aimAngle: this.aimAngle,
          }),
          onAimChange: (newAngle) => this._handleLocalAimChange(newAngle),
          onPowerChange: (p) => this._handleLocalPowerChange(p),
          onSpinChange: (sx, sy) => this._handleLocalSpinChange(sx, sy),
          onShoot: (p) => this._handleLocalShoot(p),
          onCuePlaceStart: (pos) => this._handleCuePlaceStart(pos),
          onCuePlaceMove: (pos) => this._handleCuePlaceMove(pos),
          onCuePlaceEnd: () => this._handleCuePlaceEnd(),
        },
      });

      this._bindUiEvents();
      this.fb.init();
      this._initRackForPreview();
      this._checkUrlRoomParam();

      // Responsive canvas sizing
      this.renderer.resize();
      global.addEventListener('resize', () => this.renderer.resize());
      global.addEventListener('orientationchange', () => {
        setTimeout(() => this.renderer.resize(), 120);
      });

      // Start 60fps fixed-timestep game loop
      this._lastFrameTs = performance.now();
      this._accumulator = 0;
      requestAnimationFrame((ts) => this._loop(ts));
    }

    _grabDom() {
      const $ = (id) => document.getElementById(id);
      this.dom = {
        canvas: $('poolCanvas'),
        p1Card: $('p1Card'),
        p2Card: $('p2Card'),
        p1Name: $('p1Name'),
        p2Name: $('p2Name'),
        p1Avatar: $('p1Avatar'),
        p2Avatar: $('p2Avatar'),
        p1Score: $('p1Score'),
        p2Score: $('p2Score'),
        p1Fouls: $('p1Fouls'),
        p2Fouls: $('p2Fouls'),
        turnStatusPill: $('turnStatusPill'),
        ballTray: $('ballTray'),
        netBadge: $('netBadge'),
        netBadgeText: $('netBadgeText'),
        proModeBadge: $('proModeBadge'),
        btnMute: $('btnMute'),
        muteIcon: $('muteIcon'),
        btnRules: $('btnRules'),
        btnLobby: $('btnLobby'),
        eventBanner: $('eventBanner'),
        eventBannerTitle: $('eventBannerTitle'),
        eventBannerDetail: $('eventBannerDetail'),
        waitOpponentBadge: $('waitOpponentBadge'),
        powerDock: $('powerDock'),
        powerTrack: $('powerTrack'),
        powerFill: $('powerFill'),
        powerThumb: $('powerThumb'),
        powerLabel: $('powerLabel'),
        fineSlider: $('fineTuneSlider'),
        btnFineLeft: $('btnFineLeft'),
        btnFineRight: $('btnFineRight'),
        controlHint: $('controlHint'),
        // Spin / Cue-tip strike selector
        btnSpinToggle: $('btnSpinToggle'),
        miniSpinDot: $('miniSpinDot'),
        miniSpinTag: $('miniSpinTag'),
        spinPopover: $('spinPopover'),
        btnCloseSpin: $('btnCloseSpin'),
        spinPad: $('spinPad'),
        spinPadDot: $('spinPadDot'),
        spinModeLabel: $('spinModeLabel'),
        // Lobby & Google Auth
        lobbyModal: $('lobbyModal'),
        authSignedOutBar: $('authSignedOutBar'),
        authSignedInBar: $('authSignedInBar'),
        btnGoogleSignIn: $('btnGoogleSignIn'),
        btnGoogleSignOut: $('btnGoogleSignOut'),
        btnOpenFbConfig: $('btnOpenFbConfig'),
        userAvatarImg: $('userAvatarImg'),
        userDisplayName: $('userDisplayName'),
        userStatsText: $('userStatsText'),
        authErrorMsg: $('authErrorMsg'),
        lobbyMenuView: $('lobbyMenuView'),
        lobbyOnlineView: $('lobbyOnlineView'),
        lobbyOnlineHostView: $('lobbyOnlineHostView'),
        lobbyHostView: $('lobbyHostView'),
        lobbyJoinView: $('lobbyJoinView'),
        btnOpenOnline: $('btnOpenOnline'),
        btnOnlineBackMenu: $('btnOnlineBackMenu'),
        onlineStatusMsg: $('onlineStatusMsg'),
        chkOnlinePublic: $('chkOnlinePublic'),
        chkOnlineAimAssist: $('chkOnlineAimAssist'),
        btnCreateOnlineRoom: $('btnCreateOnlineRoom'),
        onlineJoinCodeInput: $('onlineJoinCodeInput'),
        btnJoinOnlineCode: $('btnJoinOnlineCode'),
        publicRoomsList: $('publicRoomsList'),
        onlineHostCode: $('onlineHostCode'),
        btnCopyOnlineCode: $('btnCopyOnlineCode'),
        onlineHostModeBadge: $('onlineHostModeBadge'),
        onlineQrContainer: $('onlineQrContainer'),
        onlineHostStatus: $('onlineHostStatus'),
        btnCancelOnlineHost: $('btnCancelOnlineHost'),
        fbConfigModal: $('fbConfigModal'),
        btnCloseFbConfig: $('btnCloseFbConfig'),
        fbConfigTextarea: $('fbConfigTextarea'),
        fbConfigMsg: $('fbConfigMsg'),
        btnSaveFbConfig: $('btnSaveFbConfig'),
        btnResetFbConfig: $('btnResetFbConfig'),
        btnStartLocal: $('btnStartLocal'),
        chkLocalAimAssist: $('chkLocalAimAssist'),
        chkPeerAimAssist: $('chkPeerAimAssist'),
        btnOpenHost: $('btnOpenHost'),
        btnOpenJoin: $('btnOpenJoin'),
        btnCloseLobbyResume: $('btnCloseLobbyResume'),
        hostRoomCode: $('hostRoomCode'),
        btnCopyCode: $('btnCopyCode'),
        qrContainer: $('qrContainer'),
        hostStatusMsg: $('hostStatusMsg'),
        btnCancelHost: $('btnCancelHost'),
        joinCodeInput: $('joinCodeInput'),
        joinStatusMsg: $('joinStatusMsg'),
        btnConnectRoom: $('btnConnectRoom'),
        btnCancelJoin: $('btnCancelJoin'),
        // Game Over
        gameOverModal: $('gameOverModal'),
        winnerTitle: $('winnerTitle'),
        winnerReason: $('winnerReason'),
        finalScoreP1: $('finalScoreP1'),
        finalScoreP2: $('finalScoreP2'),
        btnRematch: $('btnRematch'),
        btnBackToLobby: $('btnBackToLobby'),
        // Rules
        rulesModal: $('rulesModal'),
        btnCloseRules: $('btnCloseRules'),
      };
    }

    _bindUiEvents() {
      this.dom.btnMute.addEventListener('click', () => {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        this.dom.muteIcon.textContent = muted ? '🔇' : '🔊';
      });

      this.dom.btnRules.addEventListener('click', () => {
        this.dom.rulesModal.classList.remove('hidden');
      });
      this.dom.btnCloseRules.addEventListener('click', () => {
        this.dom.rulesModal.classList.add('hidden');
      });
      this.dom.rulesModal.addEventListener('click', (e) => {
        if (e.target === this.dom.rulesModal) this.dom.rulesModal.classList.add('hidden');
      });

      // Cue-Ball Strike Position (Áp-phê) Popover & Presets
      this.dom.btnSpinToggle.addEventListener('click', () => {
        this.audio.unlock();
        if (!this.canLocalControl() || this.isTableMoving()) return;
        this.dom.spinPopover.classList.toggle('hidden');
      });
      this.dom.btnCloseSpin.addEventListener('click', () => {
        this.dom.spinPopover.classList.add('hidden');
      });
      document.querySelectorAll('.spin-preset-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.audio.unlock();
          if (!this.canLocalControl() || this.isTableMoving()) return;
          const [sx, sy] = String(btn.dataset.spinPreset || '0,0').split(',').map(Number);
          this._handleLocalSpinChange(sx || 0, sy || 0);
        });
      });

      this.dom.btnLobby.addEventListener('click', () => {
        this._openLobby('menu');
      });

      this.dom.btnCloseLobbyResume.addEventListener('click', () => {
        this.dom.lobbyModal.classList.add('hidden');
      });

      // Google Sign-In / Sign-Out & Firebase Quick Config
      this.dom.btnGoogleSignIn.addEventListener('click', () => {
        this.audio.unlock();
        this.dom.authErrorMsg.classList.add('hidden');
        if (!NineBall.isFirebaseConfigured()) {
          this._openFbConfigModal();
          return;
        }
        this.fb.signInWithGoogle();
      });

      this.dom.btnGoogleSignOut.addEventListener('click', () => {
        this.fb.signOut();
        this._openLobby('menu');
      });

      this.dom.btnOpenFbConfig.addEventListener('click', () => {
        this._openFbConfigModal();
      });
      this.dom.btnCloseFbConfig.addEventListener('click', () => {
        this.dom.fbConfigModal.classList.add('hidden');
      });
      this.dom.btnSaveFbConfig.addEventListener('click', () => {
        this._saveFbConfigFromModal();
      });
      this.dom.btnResetFbConfig.addEventListener('click', () => {
        NineBall.clearCustomFirebaseConfig();
        global.location.reload();
      });

      // Online 3G/4G (Firebase) Lobby Flows
      this.dom.btnOpenOnline.addEventListener('click', () => {
        this.audio.unlock();
        if (!NineBall.isFirebaseConfigured()) {
          this._openFbConfigModal();
          return;
        }
        if (!this.fb.user) {
          this.dom.authErrorMsg.classList.remove('hidden');
          this.dom.authErrorMsg.textContent = 'Vui lòng đăng nhập Google trước để chơi Online 3G/4G!';
          this.fb.signInWithGoogle();
          return;
        }
        this._openLobby('online');
      });

      this.dom.btnOnlineBackMenu.addEventListener('click', () => {
        this.fb.unsubscribePublicRooms();
        this._openLobby('menu');
      });

      this.dom.btnCreateOnlineRoom.addEventListener('click', async () => {
        this.audio.unlock();
        this.net.disconnect();
        this.physics.setupDiamondRack();
        this.rules.resetMatch(1);
        this.scores = { 1: 0, 2: 0 };
        const initialBoard = {
          balls: this.physics.getBallsSnapshot(),
          rules: this.rules.getStateSnapshot(),
          scores: this.scores,
        };
        const isPub = Boolean(this.dom.chkOnlinePublic.checked);
        const aimAssist = Boolean(this.dom.chkOnlineAimAssist.checked);
        this.aimAssist = aimAssist;
        this.dom.onlineStatusMsg.classList.remove('hidden');
        this.dom.onlineStatusMsg.className = 'text-xs font-medium px-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-center text-sky-300';
        this.dom.onlineStatusMsg.textContent = 'Đang tạo phòng Online trên Firebase...';
        const code = await this.fb.createOnlineRoom(isPub, initialBoard, aimAssist);
        if (code) {
          this.fb.unsubscribePublicRooms();
          this._updateOnlineHostModeBadge(aimAssist);
          this._openLobby('onlineHost');
        }
      });

      this.dom.btnCopyOnlineCode.addEventListener('click', () => {
        const code = this.fb.roomCode;
        if (!code) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(() => {
            this.dom.btnCopyOnlineCode.textContent = 'Đã chép ✓';
            setTimeout(() => (this.dom.btnCopyOnlineCode.textContent = 'Sao chép'), 1500);
          }).catch(() => {});
        }
      });

      this.dom.btnCancelOnlineHost.addEventListener('click', async () => {
        await this.fb.leaveRoom();
        this._openLobby('online');
      });

      this.dom.btnJoinOnlineCode.addEventListener('click', async () => {
        this.audio.unlock();
        const code = this.dom.onlineJoinCodeInput.value;
        this.dom.onlineStatusMsg.classList.remove('hidden');
        this.dom.onlineStatusMsg.className = 'text-xs font-medium px-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-center text-sky-300';
        this.dom.onlineStatusMsg.textContent = 'Đang kết nối vào phòng Online...';
        await this.fb.joinOnlineRoom(code);
      });

      this.dom.onlineJoinCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.dom.btnJoinOnlineCode.click();
      });

      // Local Pass & Play
      this.dom.btnStartLocal.addEventListener('click', () => {
        this.audio.unlock();
        this.net.disconnect();
        this.fb.leaveRoom();
        this.fb.unsubscribePublicRooms();
        this.fbRoomMeta = null;
        this.mode = 'local';
        this.aimAssist = Boolean(this.dom.chkLocalAimAssist.checked);
        this.scores = { 1: 0, 2: 0 };
        this.startNewRack(1);
        this.dom.lobbyModal.classList.add('hidden');
        this.dom.gameOverModal.classList.add('hidden');
        this.dom.netBadge.classList.add('hidden');
        this._updateHud();
        const modeDesc = this.aimAssist
          ? 'Người chơi 1 phá bi trước — chạm bi số 1 đầu tiên!'
          : '🔥 Chế độ Pro (Tắt thanh điều hướng hỗ trợ) — Người chơi 1 phá bi!';
        this.showBanner('Chế độ 2 người trên 1 máy', modeDesc, 'info');
      });

      // Host Room (PeerJS Wi-Fi)
      this.dom.btnOpenHost.addEventListener('click', () => {
        this.audio.unlock();
        this.aimAssist = Boolean(this.dom.chkPeerAimAssist.checked);
        this._openLobby('host');
        this.dom.hostRoomCode.textContent = '.....';
        this.dom.qrContainer.innerHTML = '<span class="text-xs text-slate-500">Đang tạo phòng...</span>';
        this.net.hostRoom();
      });

      this.dom.chkPeerAimAssist.addEventListener('change', () => {
        this.aimAssist = Boolean(this.dom.chkPeerAimAssist.checked);
      });

      this.dom.btnCancelHost.addEventListener('click', () => {
        this.net.disconnect();
        this._openLobby('menu');
      });

      this.dom.btnCopyCode.addEventListener('click', () => {
        const code = this.net.roomCode;
        if (!code) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(() => {
            this.dom.btnCopyCode.textContent = 'Đã chép ✓';
            setTimeout(() => (this.dom.btnCopyCode.textContent = 'Sao chép'), 1500);
          }).catch(() => {});
        }
      });

      // Join Room
      this.dom.btnOpenJoin.addEventListener('click', () => {
        this.audio.unlock();
        this._openLobby('join');
        this.dom.joinStatusMsg.classList.add('hidden');
        setTimeout(() => this.dom.joinCodeInput.focus(), 80);
      });

      this.dom.btnCancelJoin.addEventListener('click', () => {
        this.net.disconnect();
        this._openLobby('menu');
      });

      this.dom.btnConnectRoom.addEventListener('click', () => {
        this.audio.unlock();
        const code = this.dom.joinCodeInput.value;
        this.net.joinRoom(code);
      });

      this.dom.joinCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.dom.btnConnectRoom.click();
        }
      });

      // Game Over Modal buttons
      this.dom.btnRematch.addEventListener('click', () => {
        this.audio.unlock();
        if (this.mode === 'client') {
          this.net.send({ type: 'CLIENT_REMATCH' });
          this.dom.btnRematch.textContent = 'Đang gửi yêu cầu...';
          return;
        }
        if (this.mode === 'fb_client') {
          this.fb.guestSendAction({ type: 'REMATCH' });
          this.dom.btnRematch.textContent = 'Đang gửi yêu cầu...';
          return;
        }
        const nextStarter = this.rules.winner === 1 ? 2 : 1;
        this.startNewRack(nextStarter);
        this.dom.gameOverModal.classList.add('hidden');
        if (this.mode === 'host') {
          this._broadcastFullState(true);
        } else if (this.mode === 'fb_host') {
          this._fbPublishCurrentBoard('playing');
        }
      });

      this.dom.btnBackToLobby.addEventListener('click', () => {
        this.dom.gameOverModal.classList.add('hidden');
        this._openLobby('menu');
      });
    }

    _checkUrlRoomParam() {
      try {
        const params = new URLSearchParams(global.location.search);
        const online = params.get('online');
        if (online && online.trim().length >= 4) {
          const code = online.trim().toUpperCase().slice(0, 6);
          this.fbPendingOnlineJoinCode = code;
          this.dom.onlineJoinCodeInput.value = code;
          if (this.fb.user) {
            this._openLobby('online');
            this._onFbStatus('info', `Đã nhận mã phòng Online ${code} từ QR. Bấm "Vào mã" để đấu!`);
          } else {
            this.dom.authErrorMsg.classList.remove('hidden');
            this.dom.authErrorMsg.textContent = `Đã nhận mã phòng Online ${code} từ QR — hãy đăng nhập Google để vào phòng!`;
          }
          return;
        }

        const room = params.get('room');
        if (room && room.trim().length >= 4) {
          this.dom.joinCodeInput.value = room.trim().toUpperCase().slice(0, 6);
          this._openLobby('join');
          this._setJoinStatus(`Đã nhận mã phòng ${this.dom.joinCodeInput.value} từ QR. Bấm "Kết nối ngay"!`, 'text-emerald-300');
        }
      } catch (_) {}
    }

    _openLobby(view = 'menu') {
      this.dom.lobbyModal.classList.remove('hidden');
      this.dom.lobbyMenuView.classList.toggle('hidden', view !== 'menu');
      this.dom.lobbyOnlineView.classList.toggle('hidden', view !== 'online');
      this.dom.lobbyOnlineHostView.classList.toggle('hidden', view !== 'onlineHost');
      this.dom.lobbyHostView.classList.toggle('hidden', view !== 'host');
      this.dom.lobbyJoinView.classList.toggle('hidden', view !== 'join');
      this.dom.btnCloseLobbyResume.classList.toggle('hidden', !this.matchStarted);

      if (view === 'online') {
        this.dom.onlineStatusMsg.classList.add('hidden');
        this.fb.subscribePublicRooms((rooms) => this._renderPublicRooms(rooms));
      } else {
        this.fb.unsubscribePublicRooms();
      }
    }

    _initRackForPreview() {
      this.physics.setupDiamondRack();
      this.rules.resetMatch(1);
      this._autoAimAtLowestBall();
      this._updateHud();
    }

    startNewRack(startingPlayer = 1) {
      this.matchStarted = true;
      this.physics.setupDiamondRack();
      this.rules.resetMatch(startingPlayer);
      this.clientIsMoving = false;
      this.clientTargetBalls = null;
      this.draggingCueBall = false;
      this.power = 0;
      this._setSpin(0, 0);
      this.dom.spinPopover.classList.add('hidden');
      if (this.controls.resetPowerVisual) this.controls.resetPowerVisual();
      this._autoAimAtLowestBall();
      this._updateHud();
    }

    /** Automatically point aim line toward lowest numbered ball at start of turn */
    _autoAimAtLowestBall() {
      const cue = this.physics.balls.get(0);
      const lowestId = this.rules.getLowestBallOnTable();
      const target = lowestId ? this.physics.balls.get(lowestId) : null;
      if (cue && !cue.pocketed && target && !target.pocketed) {
        this.aimAngle = Math.atan2(target.y - cue.y, target.x - cue.x);
      } else {
        this.aimAngle = -Math.PI / 2;
      }
    }

    canLocalControl() {
      if (this.rules.phase === 'GAME_OVER') return false;
      if (this.mode === 'local') return true;
      if (this.mode === 'host') return this.rules.currentPlayer === 1 && this.net.isConnected();
      if (this.mode === 'client') return this.rules.currentPlayer === 2 && this.net.isConnected();
      if (this.mode === 'fb_host') return this.rules.currentPlayer === 1 && this.fb.isConnected();
      if (this.mode === 'fb_client') {
        return this.rules.currentPlayer === 2 && this.fb.isConnected() && !this.fbClientAwaitingSettle;
      }
      return false;
    }

    isTableMoving() {
      if (this.mode === 'client') return this.clientIsMoving;
      if (this.mode === 'fb_client') return this.physics.isMoving || this.fbClientAwaitingSettle;
      return this.physics.isMoving;
    }

    // ==================== LOCAL INPUT HANDLERS ====================

    _handleLocalAimChange(newAngle) {
      this.aimAngle = newAngle;
      this._maybeSyncAim();
    }

    _handleLocalPowerChange(p) {
      this.power = p;
      if (p > 0.02) {
        this.dom.spinPopover.classList.add('hidden');
      }
      this._maybeSyncAim();
    }

    _handleLocalSpinChange(sx, sy) {
      this._setSpin(sx, sy);
      this._maybeSyncAim();
    }

    _setSpin(sx, sy) {
      this.spinX = Number(sx) || 0;
      this.spinY = Number(sy) || 0;
      this._updateSpinVisuals();
    }

    _updateSpinVisuals() {
      const leftPct = `${50 + this.spinX * 50}%`;
      const topPct = `${50 - this.spinY * 50}%`;

      if (this.dom.spinPadDot) {
        this.dom.spinPadDot.style.left = leftPct;
        this.dom.spinPadDot.style.top = topPct;
      }
      if (this.dom.miniSpinDot) {
        this.dom.miniSpinDot.style.left = leftPct;
        this.dom.miniSpinDot.style.top = topPct;
      }

      const ax = Math.abs(this.spinX);
      const ay = Math.abs(this.spinY);
      const isActive = ax > 0.08 || ay > 0.08;

      let fullLabel = 'Đánh tâm (Stun)';
      let shortTag = 'Tâm';
      let tagColor = 'text-emerald-300';

      if (isActive) {
        const parts = [];
        if (ay > 0.12) {
          parts.push(this.spinY > 0 ? 'Cule (Trên)' : 'Trô (Dưới)');
        }
        if (ax > 0.12) {
          parts.push(this.spinX > 0 ? 'Áp-phê Phải' : 'Áp-phê Trái');
        }
        fullLabel = parts.join(' + ') || 'Xoáy nhẹ';

        if (ay > 0.12 && ax > 0.12) {
          shortTag = this.spinY > 0 ? 'Cule+' : 'Trô+';
          tagColor = this.spinY > 0 ? 'text-amber-300' : 'text-pink-300';
        } else if (ay > 0.12) {
          shortTag = this.spinY > 0 ? 'Cule' : 'Trô';
          tagColor = this.spinY > 0 ? 'text-amber-300' : 'text-pink-300';
        } else {
          shortTag = this.spinX > 0 ? 'Phải' : 'Trái';
          tagColor = 'text-sky-300';
        }
      }

      if (this.dom.spinModeLabel) {
        this.dom.spinModeLabel.textContent = fullLabel;
        this.dom.spinModeLabel.className = `text-[10px] font-semibold ${tagColor}`;
      }
      if (this.dom.miniSpinTag) {
        this.dom.miniSpinTag.textContent = shortTag;
        this.dom.miniSpinTag.className = `block text-[10px] font-extrabold ${tagColor}`;
      }
      if (this.dom.btnSpinToggle) {
        this.dom.btnSpinToggle.classList.toggle('border-amber-400/60', isActive);
        this.dom.btnSpinToggle.classList.toggle('border-white/15', !isActive);
      }
    }

    _handleLocalShoot(powerNorm) {
      if (!this.canLocalControl() || this.isTableMoving()) return;
      this.dom.spinPopover.classList.add('hidden');

      if (this.mode === 'client') {
        // Send authoritative shot command (including cue-tip spin) to PeerJS Host
        this.net.send({
          type: 'CLIENT_SHOOT',
          angle: this.aimAngle,
          power: powerNorm,
          spinX: this.spinX,
          spinY: this.spinY,
        });
        this.power = 0;
        return;
      }

      if (this.mode === 'fb_client') {
        // Send shot action to Firebase Host; Host broadcasts authoritative shot for 60fps local playback
        this.fbClientAwaitingSettle = true;
        this.fb.guestSendAction({
          type: 'SHOOT',
          angle: this.aimAngle,
          power: powerNorm,
          spinX: this.spinX,
          spinY: this.spinY,
        });
        this.power = 0;
        this._updateHud();
        return;
      }

      this._executeAuthoritativeShot(this.aimAngle, powerNorm, this.spinX, this.spinY);
    }

    _executeAuthoritativeShot(angle, powerNorm, spinX = 0, spinY = 0) {
      const cue = this.physics.balls.get(0);
      if (!cue || cue.pocketed) return;
      const shooter = this.rules.currentPlayer;
      this.lastShotCuePos = { x: cue.x, y: cue.y };
      this.aimAngle = angle;
      this.power = 0;
      this.spinX = spinX;
      this.spinY = spinY;

      this.rules.onShotStarted();
      this.physics.shoot(angle, powerNorm, spinX, spinY);
      this._updateHud();

      if (this.mode === 'host') {
        this._broadcastFullState(true);
      } else if (this.mode === 'fb_host') {
        this.fb.hostBroadcastShot({
          shooter,
          angle,
          power: powerNorm,
          spinX,
          spinY,
          cuePos: this.lastShotCuePos,
        });
      }
    }

    _handleCuePlaceStart(worldPos) {
      this.draggingCueBall = true;
      this._handleCuePlaceMove(worldPos);
    }

    _handleCuePlaceMove(worldPos) {
      const kitchenOnly = this.rules.phase === 'BREAK_PLACE';
      const { HALF_W, HALF_H, BALL_RADIUS: R, HEAD_STRING_Y } = this.cfg;
      const margin = R + 0.05;
      const minY = kitchenOnly ? HEAD_STRING_Y : -HALF_H + margin;
      const cx = Math.max(-HALF_W + margin, Math.min(HALF_W - margin, worldPos.x));
      const cy = Math.max(minY, Math.min(HALF_H - margin, worldPos.y));

      const valid = this.physics.isValidCuePlacement(cx, cy, kitchenOnly);
      this.dragPreviewPos = { x: cx, y: cy };
      this.dragValid = valid;

      if (valid) {
        if (this.mode === 'client') {
          const cue = this.physics.balls.get(0);
          if (cue) {
            cue.x = cx;
            cue.y = cy;
          }
          this.net.send({ type: 'CLIENT_PLACE_CUE', x: cx, y: cy });
        } else if (this.mode === 'fb_client') {
          this.physics.placeBall(0, cx, cy, true);
        } else {
          this.physics.placeBall(0, cx, cy, true);
          if (this.mode === 'host') {
            this._broadcastFullState(false);
          }
        }
      }
    }

    _handleCuePlaceEnd() {
      const cue = this.physics.balls.get(0);
      this.draggingCueBall = false;
      this.dragPreviewPos = null;
      this.dragValid = true;
      if (this.mode === 'host') {
        this._broadcastFullState(true);
      } else if (this.mode === 'fb_host') {
        this._fbPublishCurrentBoard();
      } else if (this.mode === 'fb_client' && cue && !cue.pocketed) {
        this.fb.guestSendAction({ type: 'PLACE_CUE', x: cue.x, y: cue.y });
      }
    }

    // ==================== NETWORKING (HOST <-> CLIENT) ====================

    _onNetStatusChange(status, msg) {
      if (this.net.role === 'host') {
        const dotColor = status === 'error' || status === 'disconnected' ? 'bg-red-400' : 'bg-emerald-400 animate-ping';
        const txtColor = status === 'error' || status === 'disconnected' ? 'text-red-300' : 'text-emerald-300';
        this.dom.hostStatusMsg.className = `text-xs font-medium flex items-center justify-center gap-2 ${txtColor}`;
        this.dom.hostStatusMsg.innerHTML = `<span class="w-2 h-2 rounded-full ${dotColor}"></span><span>${this._esc(msg)}</span>`;
      } else if (this.net.role === 'client') {
        const cls = status === 'error' || status === 'disconnected' ? 'text-red-300' : 'text-sky-300';
        this._setJoinStatus(msg, cls);
      }
    }

    _setJoinStatus(msg, colorClass = 'text-sky-300') {
      this.dom.joinStatusMsg.classList.remove('hidden');
      this.dom.joinStatusMsg.className = `text-center text-xs font-medium px-3 py-2 rounded-xl bg-slate-950/70 border border-white/10 ${colorClass}`;
      this.dom.joinStatusMsg.textContent = msg;
    }

    _onHostRoomReady(roomCode, joinUrl) {
      this.dom.hostRoomCode.textContent = roomCode;
      this.dom.qrContainer.innerHTML = '';
      if (typeof global.QRCode !== 'undefined') {
        try {
          new global.QRCode(this.dom.qrContainer, {
            text: joinUrl,
            width: 156,
            height: 156,
            colorDark: '#0f172a',
            colorLight: '#ffffff',
            correctLevel: global.QRCode.CorrectLevel.M,
          });
        } catch (_) {
          this.dom.qrContainer.innerHTML = `<span class="text-xs text-slate-700 font-mono">${roomCode}</span>`;
        }
      }
    }

    _onPeerConnected(role) {
      this.mode = role; // 'host' or 'client'
      this.scores = { 1: 0, 2: 0 };
      this.dom.lobbyModal.classList.add('hidden');
      this.dom.gameOverModal.classList.add('hidden');
      this.dom.netBadge.classList.remove('hidden');
      this.dom.netBadge.classList.add('flex');
      this.dom.netBadgeText.textContent = role === 'host' ? `HOST ${this.net.roomCode}` : `P2 ${this.net.roomCode}`;

      if (role === 'host') {
        this.aimAssist = Boolean(this.dom.chkPeerAimAssist.checked);
        this.startNewRack(1);
        this._broadcastFullState(true);
        const desc = this.aimAssist
          ? 'Bạn là Host (Người chơi 1) — Phá bi trước!'
          : 'Bạn là Host (P1) • 🔥 Chế độ Pro (Tắt tia ngắm)!';
        this.showBanner('Đã kết nối đối thủ!', desc, 'good');
      } else {
        this.matchStarted = true;
        this._updateHud();
        this.showBanner('Đã vào phòng!', 'Bạn là Client (Người chơi 2) — Đang đồng bộ bàn bi...', 'good');
      }
    }

    _onPeerDisconnected() {
      this.dom.netBadge.classList.add('hidden');
      this.showBanner('Mất kết nối P2P', 'Đối thủ đã rời phòng. Bạn có thể tạo phòng mới hoặc chơi trên 1 máy.', 'foul');
      this._updateHud();
    }

    _updatePingBadge(ms) {
      if (!this.net.isConnected()) return;
      const tag = this.mode === 'host' ? 'HOST' : 'P2';
      this.dom.netBadgeText.textContent = `${tag} • ${ms}ms`;
    }

    _maybeSyncAim() {
      if (this.mode === 'fb_host' && this.rules.currentPlayer === 1) {
        this.fb.publishAim(1, this.aimAngle, this.power, this.spinX, this.spinY);
        return;
      }
      if (this.mode === 'fb_client' && this.rules.currentPlayer === 2) {
        this.fb.publishAim(2, this.aimAngle, this.power, this.spinX, this.spinY);
        return;
      }

      if (!this.net.isConnected()) return;
      const now = performance.now();
      if (now - this.lastAimSyncTs < this.cfg.NETWORK.AIM_SYNC_MS) return;
      this.lastAimSyncTs = now;

      if (this.mode === 'host' && this.rules.currentPlayer === 1) {
        this.net.send({
          type: 'AIM_SYNC',
          angle: this.aimAngle,
          power: this.power,
          spinX: this.spinX,
          spinY: this.spinY,
        });
      } else if (this.mode === 'client' && this.rules.currentPlayer === 2) {
        this.net.send({
          type: 'CLIENT_AIM',
          angle: this.aimAngle,
          power: this.power,
          spinX: this.spinX,
          spinY: this.spinY,
        });
      }
    }

    _broadcastFullState(force = false, soundEvents = []) {
      if (this.mode !== 'host' || !this.net.isConnected()) return;
      const now = performance.now();
      if (!force && now - this.lastStateSyncTs < this.cfg.NETWORK.SYNC_INTERVAL_MS) return;
      this.lastStateSyncTs = now;

      this.net.send({
        type: 'SYNC_STATE',
        balls: this.physics.getBallsSnapshot(),
        rules: this.rules.getStateSnapshot(),
        scores: this.scores,
        isMoving: this.physics.isMoving,
        aimAngle: this.aimAngle,
        power: this.power,
        spinX: this.spinX,
        spinY: this.spinY,
        aimAssist: this.aimAssist,
        soundEvents,
      });
    }

    _onNetMessage(msg) {
      // ---- HOST RECEIVES CLIENT INPUTS ----
      if (this.mode === 'host') {
        if (msg.type === 'CLIENT_AIM' && this.rules.currentPlayer === 2 && !this.physics.isMoving) {
          if (typeof msg.angle === 'number') this.aimAngle = msg.angle;
          if (typeof msg.power === 'number') this.power = Math.max(0, Math.min(1, msg.power));
          if (typeof msg.spinX === 'number' && typeof msg.spinY === 'number') {
            this._setSpin(msg.spinX, msg.spinY);
          }
          return;
        }
        if (msg.type === 'CLIENT_PLACE_CUE' && this.rules.currentPlayer === 2 && !this.physics.isMoving) {
          const canPlace = this.rules.phase === 'BALL_IN_HAND' || this.rules.phase === 'BREAK_PLACE';
          const kitchenOnly = this.rules.phase === 'BREAK_PLACE';
          if (canPlace && this.physics.isValidCuePlacement(msg.x, msg.y, kitchenOnly)) {
            this.physics.placeBall(0, msg.x, msg.y, true);
            this._broadcastFullState(false);
          }
          return;
        }
        if (msg.type === 'CLIENT_SHOOT' && this.rules.currentPlayer === 2 && !this.physics.isMoving) {
          if (this.rules.phase !== 'GAME_OVER') {
            this._executeAuthoritativeShot(
              Number(msg.angle) || 0,
              Number(msg.power) || 0.3,
              Number(msg.spinX) || 0,
              Number(msg.spinY) || 0
            );
          }
          return;
        }
        if (msg.type === 'CLIENT_REMATCH' && this.rules.phase === 'GAME_OVER') {
          const nextStarter = this.rules.winner === 1 ? 2 : 1;
          this.startNewRack(nextStarter);
          this.dom.gameOverModal.classList.add('hidden');
          this._broadcastFullState(true);
          return;
        }
        return;
      }

      // ---- CLIENT RECEIVES AUTHORITATIVE HOST STATE ----
      if (this.mode === 'client') {
        if (msg.type === 'AIM_SYNC' && this.rules.currentPlayer === 1) {
          if (typeof msg.angle === 'number') this.aimAngle = msg.angle;
          if (typeof msg.power === 'number') this.power = msg.power;
          if (typeof msg.spinX === 'number' && typeof msg.spinY === 'number') {
            this._setSpin(msg.spinX, msg.spinY);
          }
          return;
        }

        if (msg.type === 'SYNC_STATE') {
          const prevEventTs = this.rules.lastEvent ? this.rules.lastEvent.timestamp : 0;
          const prevTurn = this.rules.currentPlayer;
          const prevPhase = this.rules.phase;

          this.clientIsMoving = Boolean(msg.isMoving);
          if (msg.scores) this.scores = { ...msg.scores };
          if (typeof msg.aimAssist === 'boolean') this.aimAssist = msg.aimAssist;

          // Apply ball positions (snap immediately when resting, lerp while moving)
          if (!this.clientIsMoving || !this.clientTargetBalls) {
            this.physics.applyBallsSnapshot(msg.balls);
            this.clientTargetBalls = msg.balls;
          } else {
            this.clientTargetBalls = msg.balls;
            // Still detect newly pocketed balls immediately
            for (const s of msg.balls) {
              const b = this.physics.balls.get(s.id);
              if (b && !b.pocketed && s.pocketed) {
                this.physics.applyBallsSnapshot([s]);
              }
            }
          }

          this.rules.applyStateSnapshot(msg.rules);

          // If Host is shooting/aiming, mirror Host's aim angle & spin
          if (this.rules.currentPlayer === 1 && typeof msg.aimAngle === 'number') {
            this.aimAngle = msg.aimAngle;
            this.power = msg.power || 0;
            if (typeof msg.spinX === 'number' && typeof msg.spinY === 'number') {
              this._setSpin(msg.spinX, msg.spinY);
            }
          }

          // If turn just became Client's turn after a shot, auto-aim at lowest ball & reset spin
          if (
            this.rules.currentPlayer === 2 &&
            !this.clientIsMoving &&
            (prevTurn !== 2 || prevPhase === 'SHOOTING')
          ) {
            this._setSpin(0, 0);
            this._autoAimAtLowestBall();
          }

          // Play synced sound effects
          if (Array.isArray(msg.soundEvents) && msg.soundEvents.length > 0) {
            this._playSoundEvents(msg.soundEvents);
          }

          // Show new rule banner & win modal when event changes
          const newEvent = this.rules.lastEvent;
          if (newEvent && newEvent.timestamp && newEvent.timestamp !== prevEventTs) {
            this.showBanner(newEvent.title, newEvent.detail, newEvent.type);
            if (newEvent.type === 'foul' || newEvent.type === 'warning') this.audio.playFoul();
            if (newEvent.type === 'win') this.audio.playWin();
          }

          if (this.rules.phase === 'GAME_OVER') {
            this._showGameOverModal();
          } else {
            this.dom.gameOverModal.classList.add('hidden');
            this.dom.btnRematch.textContent = '🔄 Chơi ván mới';
          }

          this._updateHud();
        }
      }
    }

    // ==================== MAIN 60FPS FIXED-TIMESTEP LOOP ====================

    _loop(now) {
      const rawDt = Math.min(0.05, (now - this._lastFrameTs) / 1000);
      this._lastFrameTs = now;

      if (this.mode === 'client') {
        this._stepClientInterpolation(rawDt);
      } else if (this.mode === 'fb_client') {
        this._stepFbClientLocalPlayback(rawDt);
      } else {
        this._stepAuthoritativePhysics(rawDt);
      }

      // Render current table frame
      const isOnlineConnected = this.net.isConnected() || this.fb.isConnected();
      const showAim =
        this.rules.phase !== 'GAME_OVER' &&
        !this.isTableMoving() &&
        !this.draggingCueBall &&
        (this.canLocalControl() || isOnlineConnected);

      this.renderer.render(
        {
          phase: this.rules.phase,
          aimAngle: this.aimAngle,
          power: this.power,
          spinX: this.spinX,
          spinY: this.spinY,
          aimAssist: this.aimAssist,
          canControl: this.canLocalControl(),
          lowestBall: this.rules.getLowestBallOnTable(),
          draggingCueBall: this.draggingCueBall,
          dragPreviewPos: this.dragPreviewPos,
          dragValid: this.dragValid,
          isBreakShot: this.rules.isBreakShot,
          lastShotCuePos: this.lastShotCuePos,
          showAim,
        },
        rawDt
      );

      requestAnimationFrame((ts) => this._loop(ts));
    }

    _stepAuthoritativePhysics(rawDt) {
      const fixedDt = this.cfg.PHYSICS.FIXED_DT;
      this._accumulator += rawDt;

      let pendingSounds = [];
      let shotJustFinished = false;

      while (this._accumulator >= fixedDt) {
        const wasMoving = this.physics.isMoving;
        const { stillMoving, soundEvents } = this.physics.stepFrame();
        if (soundEvents.length) pendingSounds.push(...soundEvents);

        if (wasMoving && !stillMoving && this.rules.phase === 'SHOOTING') {
          shotJustFinished = true;
        }
        this._accumulator -= fixedDt;
      }

      if (pendingSounds.length > 0) {
        this._playSoundEvents(pendingSounds);
      }

      if (shotJustFinished) {
        const result = this.rules.evaluateShot(this.physics.shotTelemetry);
        this.showBanner(result.title, result.detail, result.type);

        if (result.type === 'win') {
          this.scores[this.rules.winner] += 1;
          this.audio.playWin();
          this._showGameOverModal();
          if (this.mode === 'fb_host') {
            this.fb.recordMatchResult(this.rules.winner === 1);
          }
        } else if (result.foul) {
          this.audio.playFoul();
        }

        // Reset cue-tip spin back to center after every completed shot
        this._setSpin(0, 0);
        if (this.rules.phase !== 'GAME_OVER') {
          this._autoAimAtLowestBall();
        }

        this._updateHud();
        if (this.mode === 'host') {
          this._broadcastFullState(true, pendingSounds);
        } else if (this.mode === 'fb_host') {
          this._fbPublishCurrentBoard(this.rules.phase === 'GAME_OVER' ? 'finished' : 'playing');
        }
        return;
      }

      // Stream live authoritative ball positions to Client while balls are moving (PeerJS only)
      if (this.mode === 'host' && (this.physics.isMoving || pendingSounds.length > 0)) {
        this._broadcastFullState(pendingSounds.length > 0, pendingSounds);
      }
    }

    /** Firebase 3G/4G Client runs silky 60fps local Box2D playback while awaiting Host's settled rules */
    _stepFbClientLocalPlayback(rawDt) {
      const fixedDt = this.cfg.PHYSICS.FIXED_DT;
      this._accumulator += rawDt;
      const pendingSounds = [];

      while (this._accumulator >= fixedDt) {
        const { soundEvents } = this.physics.stepFrame();
        if (soundEvents.length) pendingSounds.push(...soundEvents);
        this._accumulator -= fixedDt;
      }

      if (pendingSounds.length > 0) {
        this._playSoundEvents(pendingSounds);
      }
    }

    // ==================== FIREBASE 3G/4G HANDLERS ====================

    _openFbConfigModal() {
      const cur = NineBall.getFirebaseConfig();
      this.dom.fbConfigTextarea.value = JSON.stringify(cur, null, 2);
      this.dom.fbConfigMsg.classList.add('hidden');
      this.dom.fbConfigModal.classList.remove('hidden');
    }

    _saveFbConfigFromModal() {
      const raw = (this.dom.fbConfigTextarea.value || '').trim();
      try {
        // Accept pure JSON or JS object snippet pasted from Firebase Console
        const jsonLike = raw
          .replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')
          .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
          .replace(/'/g, '"')
          .replace(/,\s*}/g, '}');
        const parsed = JSON.parse(jsonLike);
        if (!parsed.apiKey || !parsed.projectId || !parsed.authDomain) {
          throw new Error('Thiếu apiKey, authDomain hoặc projectId');
        }
        NineBall.saveCustomFirebaseConfig(parsed);
        this.dom.fbConfigMsg.classList.remove('hidden');
        this.dom.fbConfigMsg.className = 'text-xs text-center font-semibold text-emerald-300';
        this.dom.fbConfigMsg.textContent = 'Đã lưu cấu hình Firebase! Đang tải lại...';
        setTimeout(() => global.location.reload(), 600);
      } catch (err) {
        this.dom.fbConfigMsg.classList.remove('hidden');
        this.dom.fbConfigMsg.className = 'text-xs text-center font-semibold text-red-300';
        this.dom.fbConfigMsg.textContent = 'Cấu hình không hợp lệ: ' + err.message;
      }
    }

    _onFbConfigMissing() {
      this.dom.authSignedOutBar.classList.remove('hidden');
      this.dom.authSignedInBar.classList.add('hidden');
    }

    _onFbAuthChange(user, profile) {
      this.dom.authErrorMsg.classList.add('hidden');
      if (user) {
        this.dom.authSignedOutBar.classList.add('hidden');
        this.dom.authSignedInBar.classList.remove('hidden');
        this.dom.authSignedInBar.classList.add('flex');
        this.dom.userDisplayName.textContent = (profile && profile.displayName) || user.displayName || 'Cơ thủ';
        const wins = (profile && profile.wins) || 0;
        const losses = (profile && profile.losses) || 0;
        this.dom.userStatsText.textContent = `Thắng ${wins} • Thua ${losses}`;
        if (user.photoURL) {
          this.dom.userAvatarImg.src = user.photoURL;
          this.dom.userAvatarImg.classList.remove('hidden');
        }
        // If opened via ?online=CODE QR link, jump right into Online lobby after Google login!
        if (this.fbPendingOnlineJoinCode) {
          const code = this.fbPendingOnlineJoinCode;
          this.fbPendingOnlineJoinCode = null;
          this.dom.onlineJoinCodeInput.value = code;
          this._openLobby('online');
          this._onFbStatus('info', `Đã đăng nhập! Bấm "Vào mã" để vào phòng ${code}.`);
        }
      } else {
        this.dom.authSignedOutBar.classList.remove('hidden');
        this.dom.authSignedInBar.classList.add('hidden');
        this.dom.authSignedInBar.classList.remove('flex');
      }
    }

    _onFbStatus(type, msg) {
      const color = type === 'error' ? 'text-red-300' : 'text-sky-300';
      if (!this.dom.lobbyOnlineView.classList.contains('hidden')) {
        this.dom.onlineStatusMsg.classList.remove('hidden');
        this.dom.onlineStatusMsg.className = `text-xs font-medium px-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-center ${color}`;
        this.dom.onlineStatusMsg.textContent = msg;
      } else {
        this.dom.authErrorMsg.classList.remove('hidden');
        this.dom.authErrorMsg.textContent = msg;
      }
    }

    _renderPublicRooms(rooms) {
      if (!rooms || rooms.length === 0) {
        this.dom.publicRoomsList.innerHTML =
          '<div class="text-center text-xs text-slate-500 py-4 rounded-xl bg-slate-950/50 border border-white/5">Chưa có phòng công khai nào. Hãy tạo phòng mới!</div>';
        return;
      }

      this.dom.publicRoomsList.innerHTML = rooms
        .map((r) => {
          const name = this._esc(r.hostName || 'Cơ thủ');
          const code = this._esc(r.code || r.id);
          const hasAssist = r.aimAssist !== false;
          const modePill = hasAssist
            ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[9px] font-bold">🎯 Có tia ngắm</span>'
            : '<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[9px] font-bold">🔥 Pro (Tắt ngắm)</span>';
          const avatar = r.hostPhoto
            ? `<img src="${this._esc(r.hostPhoto)}" alt="" referrerpolicy="no-referrer" class="w-8 h-8 rounded-full object-cover border border-sky-400/50 shrink-0" />`
            : `<div class="w-8 h-8 rounded-full bg-sky-500/20 border border-sky-400/50 flex items-center justify-center text-xs font-bold text-sky-300 shrink-0">🎱</div>`;
          return `<div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/80 border border-white/10">
            <div class="flex items-center gap-2 min-w-0">
              ${avatar}
              <div class="min-w-0">
                <div class="text-xs font-bold text-white truncate">${name}</div>
                <div class="flex items-center gap-1.5 mt-0.5">
                  <span class="text-[10px] font-mono text-sky-300">Mã: ${code}</span>
                  ${modePill}
                </div>
              </div>
            </div>
            <button type="button" data-join-online="${code}"
                    class="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-extrabold text-[11px] active:scale-95 transition shrink-0">
              Đấu ngay
            </button>
          </div>`;
        })
        .join('');

      this.dom.publicRoomsList.querySelectorAll('[data-join-online]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.audio.unlock();
          this.fb.joinOnlineRoom(btn.dataset.joinOnline);
        });
      });
    }

    _onFbRoomCreated(code, joinUrl) {
      this.dom.onlineHostCode.textContent = code;
      this.dom.onlineQrContainer.innerHTML = '';
      if (typeof global.QRCode !== 'undefined') {
        try {
          new global.QRCode(this.dom.onlineQrContainer, {
            text: joinUrl,
            width: 148,
            height: 148,
            colorDark: '#0f172a',
            colorLight: '#ffffff',
            correctLevel: global.QRCode.CorrectLevel.M,
          });
        } catch (_) {
          this.dom.onlineQrContainer.innerHTML = `<span class="text-xs text-slate-700 font-mono">${code}</span>`;
        }
      }
    }

    _updateOnlineHostModeBadge(aimAssist) {
      if (!this.dom.onlineHostModeBadge) return;
      if (aimAssist) {
        this.dom.onlineHostModeBadge.className =
          'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[11px] font-bold text-emerald-300';
        this.dom.onlineHostModeBadge.textContent = '🎯 Có thanh điều hướng hỗ trợ';
      } else {
        this.dom.onlineHostModeBadge.className =
          'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/35 text-[11px] font-bold text-amber-300';
        this.dom.onlineHostModeBadge.textContent = '🔥 Chế độ Pro (Tắt thanh điều hướng)';
      }
    }

    _onFbMatchConnected(role, code, meta) {
      this.mode = role; // 'fb_host' | 'fb_client'
      this.fbRoomMeta = meta || this.fb.roomData || null;
      if (this.fbRoomMeta && typeof this.fbRoomMeta.aimAssist === 'boolean') {
        this.aimAssist = this.fbRoomMeta.aimAssist;
      }
      this.scores = { 1: 0, 2: 0 };
      this.fbClientAwaitingSettle = false;
      this.fbLastRecordedGameTs = 0;

      this.dom.lobbyModal.classList.add('hidden');
      this.dom.gameOverModal.classList.add('hidden');
      this.dom.netBadge.classList.remove('hidden');
      this.dom.netBadge.classList.add('flex');
      this.dom.netBadgeText.textContent = `4G • ${code}`;

      const proSuffix = this.aimAssist ? '' : ' • 🔥 Chế độ Pro (Tắt tia ngắm)!';
      if (role === 'fb_host') {
        this.startNewRack(1);
        this._fbPublishCurrentBoard('playing');
        this.showBanner('Đã ghép trận Online 3G/4G!', `Bạn là Chủ phòng (P1) — Phá bi trước!${proSuffix}`, 'good');
      } else {
        this.matchStarted = true;
        this._updateHud();
        this.showBanner('Đã vào phòng Online 3G/4G!', `Bạn là Người chơi 2 — Đang đồng bộ bàn bi...${proSuffix}`, 'good');
      }
    }

    _onFbRoomMeta(meta) {
      this.fbRoomMeta = meta;
      if (meta && typeof meta.aimAssist === 'boolean') {
        this.aimAssist = meta.aimAssist;
      }
      this._updateHud();
    }

    _onFbRemoteAim(aim) {
      if (this.isTableMoving()) return;
      if (typeof aim.angle === 'number') this.aimAngle = aim.angle;
      if (typeof aim.power === 'number') this.power = aim.power;
      if (typeof aim.spinX === 'number' && typeof aim.spinY === 'number') {
        this._setSpin(aim.spinX, aim.spinY);
      }
    }

    _onFbGuestAction(action) {
      if (this.mode !== 'fb_host') return;
      if (action.type === 'PLACE_CUE' && this.rules.currentPlayer === 2 && !this.physics.isMoving) {
        const canPlace = this.rules.phase === 'BALL_IN_HAND' || this.rules.phase === 'BREAK_PLACE';
        const kitchenOnly = this.rules.phase === 'BREAK_PLACE';
        if (canPlace && this.physics.isValidCuePlacement(action.x, action.y, kitchenOnly)) {
          this.physics.placeBall(0, action.x, action.y, true);
          this._fbPublishCurrentBoard();
        }
        return;
      }
      if (action.type === 'SHOOT' && this.rules.currentPlayer === 2 && !this.physics.isMoving) {
        if (this.rules.phase !== 'GAME_OVER') {
          this._executeAuthoritativeShot(
            Number(action.angle) || 0,
            Number(action.power) || 0.3,
            Number(action.spinX) || 0,
            Number(action.spinY) || 0
          );
        }
        return;
      }
      if (action.type === 'REMATCH' && this.rules.phase === 'GAME_OVER') {
        const nextStarter = this.rules.winner === 1 ? 2 : 1;
        this.startNewRack(nextStarter);
        this.dom.gameOverModal.classList.add('hidden');
        this._fbPublishCurrentBoard('playing');
      }
    }

    _onFbAuthoritativeShot(shot) {
      if (this.mode !== 'fb_client') return;
      this.fbClientAwaitingSettle = true;
      this.aimAngle = shot.angle;
      this.power = 0;
      this._setSpin(shot.spinX || 0, shot.spinY || 0);

      if (shot.cuePos && typeof shot.cuePos.x === 'number') {
        this.physics.placeBall(0, shot.cuePos.x, shot.cuePos.y, true);
        this.lastShotCuePos = { x: shot.cuePos.x, y: shot.cuePos.y };
      }

      // Run silky-smooth 60fps local Box2D shot playback while waiting for Host's authoritative result!
      this.rules.phase = 'SHOOTING';
      this.physics.shoot(shot.angle, shot.power, shot.spinX || 0, shot.spinY || 0);
      this._updateHud();
    }

    _onFbAuthoritativeBoardState(board) {
      if (this.mode !== 'fb_client' || !board) return;
      const prevEventTs = this.rules.lastEvent ? this.rules.lastEvent.timestamp : 0;
      const prevTurn = this.rules.currentPlayer;
      const prevPhase = this.rules.phase;

      this.fbClientAwaitingSettle = false;
      if (board.scores) this.scores = { ...board.scores };
      if (board.balls) this.physics.syncBodiesToSnapshot(board.balls);
      if (board.rules) this.rules.applyStateSnapshot(board.rules);

      this._setSpin(0, 0);
      if (
        this.rules.currentPlayer === 2 &&
        this.rules.phase !== 'GAME_OVER' &&
        (prevTurn !== 2 || prevPhase === 'SHOOTING')
      ) {
        this._autoAimAtLowestBall();
      }

      const newEvent = this.rules.lastEvent;
      if (newEvent && newEvent.timestamp && newEvent.timestamp !== prevEventTs) {
        this.showBanner(newEvent.title, newEvent.detail, newEvent.type);
        if (newEvent.type === 'foul' || newEvent.type === 'warning') this.audio.playFoul();
        if (newEvent.type === 'win') this.audio.playWin();
      }

      if (this.rules.phase === 'GAME_OVER') {
        this._showGameOverModal();
        const winTs = (newEvent && newEvent.timestamp) || Date.now();
        if (winTs !== this.fbLastRecordedGameTs) {
          this.fbLastRecordedGameTs = winTs;
          this.fb.recordMatchResult(this.rules.winner === 2);
        }
      } else {
        this.dom.gameOverModal.classList.add('hidden');
        this.dom.btnRematch.textContent = '🔄 Chơi ván mới';
      }

      this._updateHud();
    }

    _onFbRoomClosed() {
      this.fbClientAwaitingSettle = false;
      this.dom.netBadge.classList.add('hidden');
      this.showBanner('Phòng Online đã đóng', 'Đối thủ đã rời phòng đấu. Bạn có thể tạo phòng mới trong Sảnh.', 'foul');
      this._updateHud();
    }

    _fbPublishCurrentBoard(statusOverride = null) {
      if (this.mode !== 'fb_host') return;
      this.fb.hostPublishBoardState(
        {
          balls: this.physics.getBallsSnapshot(),
          rules: this.rules.getStateSnapshot(),
          scores: this.scores,
        },
        statusOverride
      );
    }

    _stepClientInterpolation(dt) {
      this.physics.stepClientVisuals(dt);
      if (!this.clientTargetBalls || !this.clientIsMoving) return;

      const lerpFactor = Math.min(1, dt * 28);
      for (const s of this.clientTargetBalls) {
        const b = this.physics.balls.get(s.id);
        if (!b || b.pocketed) continue;
        b.x += (s.x - b.x) * lerpFactor;
        b.y += (s.y - b.y) * lerpFactor;
        if (typeof s.rollX === 'number') b.rollX = s.rollX;
        if (typeof s.rollY === 'number') b.rollY = s.rollY;
      }
    }

    _playSoundEvents(events) {
      for (const ev of events) {
        if (ev.type === 'cue') this.audio.playCueStrike(ev.intensity);
        else if (ev.type === 'ball') this.audio.playBallHit(ev.intensity);
        else if (ev.type === 'cushion') this.audio.playCushionHit(ev.intensity);
        else if (ev.type === 'pocket') this.audio.playPocketDrop(ev.isCue);
      }
    }

    // ==================== HUD & VISUAL FEEDBACK ====================

    _updateHud() {
      const cur = this.rules.currentPlayer;
      const lowest = this.rules.getLowestBallOnTable();
      const canCtrl = this.canLocalControl();
      const moving = this.isTableMoving();

      // Player labels & Google Avatars depending on mode
      if (this.mode === 'fb_host' || this.mode === 'fb_client') {
        const meta = this.fbRoomMeta || this.fb.roomData || {};
        this.dom.p1Name.textContent = meta.hostName || (this.mode === 'fb_host' ? 'Bạn (Host)' : 'Chủ phòng');
        this.dom.p2Name.textContent = meta.guestName || (this.mode === 'fb_client' ? 'Bạn (P2)' : 'Đối thủ');
        this._setHudAvatar(this.dom.p1Avatar, meta.hostPhoto);
        this._setHudAvatar(this.dom.p2Avatar, meta.guestPhoto);
      } else if (this.mode === 'host') {
        this.dom.p1Name.textContent = 'Bạn (Host)';
        this.dom.p2Name.textContent = 'Đối thủ (P2)';
        this._setHudAvatar(this.dom.p1Avatar, null);
        this._setHudAvatar(this.dom.p2Avatar, null);
      } else if (this.mode === 'client') {
        this.dom.p1Name.textContent = 'Đối thủ (Host)';
        this.dom.p2Name.textContent = 'Bạn (Client)';
        this._setHudAvatar(this.dom.p1Avatar, null);
        this._setHudAvatar(this.dom.p2Avatar, null);
      } else {
        this.dom.p1Name.textContent = 'Người chơi 1';
        this.dom.p2Name.textContent = 'Người chơi 2';
        this._setHudAvatar(this.dom.p1Avatar, null);
        this._setHudAvatar(this.dom.p2Avatar, null);
      }

      this.dom.p1Score.textContent = String(this.scores[1]);
      this.dom.p2Score.textContent = String(this.scores[2]);

      // Active turn ring highlights
      this.dom.p1Card.classList.toggle('border-emerald-400', cur === 1);
      this.dom.p1Card.classList.toggle('bg-emerald-950/40', cur === 1);
      this.dom.p1Card.classList.toggle('border-white/10', cur !== 1);

      this.dom.p2Card.classList.toggle('border-sky-400', cur === 2);
      this.dom.p2Card.classList.toggle('bg-sky-950/40', cur === 2);
      this.dom.p2Card.classList.toggle('border-white/10', cur !== 2);

      // Consecutive Foul pips (3 pips per player)
      this._renderFoulPips(this.dom.p1Fouls, this.rules.consecutiveFouls[1]);
      this._renderFoulPips(this.dom.p2Fouls, this.rules.consecutiveFouls[2]);

      // Status pill
      const whoText =
        this.mode === 'local'
          ? `Lượt P${cur}`
          : canCtrl
          ? 'Lượt của BẠN'
          : 'Lượt đối thủ';
      if (this.rules.phase === 'BALL_IN_HAND') {
        this.dom.turnStatusPill.textContent = `${whoText} • Đặt bi tự do → Bi #${lowest || 9}`;
        this.dom.turnStatusPill.className = 'text-[11px] font-bold text-amber-300 truncate';
      } else if (this.rules.phase === 'BREAK_PLACE') {
        this.dom.turnStatusPill.textContent = `${whoText} • Phá bi → Bi #1`;
        this.dom.turnStatusPill.className = 'text-[11px] font-bold text-emerald-300 truncate';
      } else if (this.rules.phase === 'GAME_OVER') {
        this.dom.turnStatusPill.textContent = `Kết thúc ván đấu`;
        this.dom.turnStatusPill.className = 'text-[11px] font-bold text-amber-300 truncate';
      } else {
        this.dom.turnStatusPill.textContent = `${whoText} • Mục tiêu: Bi #${lowest || 9}`;
        this.dom.turnStatusPill.className = `text-[11px] font-bold truncate ${cur === 1 ? 'text-emerald-300' : 'text-sky-300'}`;
      }

      // Render Balls 1..9 status tray
      let trayHtml = '';
      for (let id = 1; id <= 9; id++) {
        const b = this.physics.balls.get(id);
        const spec = this.cfg.BALL_SPECS[id];
        const pocketed = b && b.pocketed;
        const isTarget = !pocketed && id === lowest;
        const bgStyle = id === 9 ? '' : `background:${spec.color};`;
        const extraCls = id === 9 ? 'ball-9-badge' : '';
        const dimCls = pocketed ? 'opacity-20 scale-90 grayscale' : 'opacity-100';
        const ringCls = isTarget ? 'ring-2 ring-amber-300 target-pulse scale-110' : 'ring-1 ring-white/25';

        trayHtml += `<span class="w-5 h-5 rounded-full flex items-center justify-center transition-all ${extraCls} ${dimCls} ${ringCls}" style="${bgStyle}">
          <span class="w-3 h-3 rounded-full bg-white text-[9px] font-black text-slate-950 flex items-center justify-center leading-none">${id}</span>
        </span>`;
      }
      this.dom.ballTray.innerHTML = trayHtml;

      // Show PRO badge in top HUD when aim assist is disabled
      if (this.dom.proModeBadge) {
        this.dom.proModeBadge.classList.toggle('hidden', this.aimAssist);
        this.dom.proModeBadge.classList.toggle('flex', !this.aimAssist);
      }

      // Contextual bottom hint, Power bar & Spin button lock visual
      const controlsDisabled = !canCtrl || moving || this.rules.phase === 'GAME_OVER';
      this.dom.powerDock.classList.toggle('opacity-40', controlsDisabled);
      this.dom.btnSpinToggle.classList.toggle('opacity-40', controlsDisabled);
      if (controlsDisabled) {
        this.dom.spinPopover.classList.add('hidden');
      }
      this.dom.waitOpponentBadge.classList.toggle('hidden', this.mode === 'local' || canCtrl || this.rules.phase === 'GAME_OVER');

      if (!canCtrl && this.mode !== 'local') {
        this.dom.controlHint.textContent = 'Đang chờ đối thủ đánh...';
      } else if (this.rules.phase === 'BALL_IN_HAND') {
        this.dom.controlHint.textContent = 'Kéo bi cái để đặt tự do • Kéo ngoài để ngắm';
      } else if (this.rules.phase === 'BREAK_PLACE') {
        this.dom.controlHint.textContent = 'Kéo bi cái trong vùng phá hoặc kéo lực để phá';
      } else {
        this.dom.controlHint.textContent = 'Chạm & kéo bàn để ngắm • Kéo thanh lực để đánh';
      }
    }

    _renderFoulPips(el, count) {
      let html = '';
      for (let i = 1; i <= 3; i++) {
        const active = i <= count;
        html += `<span class="w-2 h-2 rounded-full ${active ? 'bg-red-500 shadow-[0_0_6px_#ef4444]' : 'bg-slate-700'}"></span>`;
      }
      el.innerHTML = html;
    }

    showBanner(title, detail, type = 'info') {
      const el = this.dom.eventBanner;
      this.dom.eventBannerTitle.textContent = title || '';
      this.dom.eventBannerDetail.textContent = detail || '';

      const titleColors = {
        info: 'text-sky-300',
        good: 'text-emerald-300',
        foul: 'text-red-400',
        warning: 'text-amber-300',
        win: 'text-amber-300',
      };
      this.dom.eventBannerTitle.className = `text-xs font-extrabold tracking-wide ${titleColors[type] || 'text-white'}`;

      el.classList.remove('opacity-0', '-translate-y-2');
      el.classList.add('opacity-100', 'translate-y-0');

      clearTimeout(this.bannerTimer);
      const duration = type === 'foul' || type === 'warning' || type === 'win' ? 4200 : 2800;
      this.bannerTimer = setTimeout(() => {
        el.classList.add('opacity-0', '-translate-y-2');
        el.classList.remove('opacity-100', 'translate-y-0');
      }, duration);
    }

    _setHudAvatar(imgEl, url) {
      if (!imgEl) return;
      if (url) {
        imgEl.src = url;
        imgEl.classList.remove('hidden');
      } else {
        imgEl.classList.add('hidden');
        imgEl.removeAttribute('src');
      }
    }

    _showGameOverModal() {
      const w = this.rules.winner;
      let label = `Người chơi ${w} Chiến Thắng!`;
      if (this.mode === 'host' || this.mode === 'fb_host') {
        label = w === 1 ? 'Bạn (Chủ phòng) Chiến Thắng!' : 'Đối thủ Chiến Thắng!';
      } else if (this.mode === 'client' || this.mode === 'fb_client') {
        label = w === 2 ? 'Bạn Chiến Thắng!' : 'Đối thủ (Chủ phòng) Chiến Thắng!';
      }

      this.dom.winnerTitle.textContent = label;
      this.dom.winnerReason.textContent = this.rules.winReason;
      this.dom.finalScoreP1.textContent = String(this.scores[1]);
      this.dom.finalScoreP2.textContent = String(this.scores[2]);
      this.dom.btnRematch.textContent = '🔄 Chơi ván mới';
      this.dom.gameOverModal.classList.remove('hidden');
    }

    _esc(str) {
      return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }
  }

  // Dynamic fallback loader for Box2D (Planck.js) across multiple CDNs
  function loadScriptOnce(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed: ' + url));
      document.head.appendChild(s);
    });
  }

  async function ensurePlanckLoaded() {
    if (global.planck || global.Planck) return true;
    const fallbacks = [
      'https://unpkg.com/planck/dist/planck.min.js',
      'https://cdn.jsdelivr.net/npm/planck-js/dist/planck.min.js',
      'https://unpkg.com/planck-js/dist/planck.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/planck-js/0.3.31/planck.min.js',
    ];
    for (const url of fallbacks) {
      try {
        await loadScriptOnce(url);
        if (global.planck || global.Planck) return true;
      } catch (_) {
        // Try next CDN mirror
      }
    }
    return false;
  }

  // Bootstrap once DOM and Box2D (Planck.js) are ready
  document.addEventListener('DOMContentLoaded', async () => {
    const ok = await ensurePlanckLoaded();
    if (!ok) {
      alert('Không thể tải thư viện vật lý Box2D (Planck.js). Vui lòng kiểm tra kết nối mạng và tải lại trang.');
      return;
    }
    NineBall.app = new GameApp();
  });
})(window);
