/**
 * NineBall Pool — PeerJS (WebRTC) Host-Client Multiplayer Manager
 * Authoritative Host runs Box2D physics & rules; Client renders synced state & sends inputs.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class NetworkManager {
    constructor(handlers = {}) {
      this.cfg = NineBall.CONFIG.NETWORK;
      this.handlers = handlers;
      this.peer = null;
      this.conn = null;
      this.role = 'local'; // 'local' | 'host' | 'client'
      this.roomCode = '';
      this.status = 'idle'; // 'idle' | 'creating' | 'waiting' | 'connecting' | 'connected' | 'disconnected' | 'error'
      this.pingMs = null;
      this._pingTimer = null;
      this._connectTimeout = null;
      this._retryCount = 0;
    }

    _peerConfig() {
      return {
        debug: 0,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
          ],
        },
      };
    }

    generateRoomCode() {
      const chars = this.cfg.CODE_CHARS;
      let code = '';
      for (let i = 0; i < this.cfg.CODE_LENGTH; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      return code;
    }

    getJoinUrl(roomCode) {
      if (global.location && /^https?:/.test(global.location.protocol)) {
        const base = `${global.location.origin}${global.location.pathname}`;
        return `${base}?room=${encodeURIComponent(roomCode)}`;
      }
      return roomCode;
    }

    _setStatus(status, message = '') {
      this.status = status;
      if (this.handlers.onStatusChange) {
        this.handlers.onStatusChange(status, message);
      }
    }

    /** Start hosting a room as authoritative server (Player 1) */
    hostRoom() {
      this.disconnect();
      if (typeof global.Peer === 'undefined') {
        this._setStatus('error', 'Không tải được thư viện PeerJS. Kiểm tra kết nối Internet.');
        return;
      }

      this.role = 'host';
      this._retryCount = 0;
      this._tryOpenHost();
    }

    _tryOpenHost() {
      this.roomCode = this.generateRoomCode();
      const peerId = `${this.cfg.PEER_PREFIX}${this.roomCode}`;
      this._setStatus('creating', 'Đang khởi tạo phòng WebRTC...');

      try {
        this.peer = new global.Peer(peerId, this._peerConfig());
      } catch (err) {
        this._setStatus('error', 'Lỗi khởi tạo PeerJS: ' + err.message);
        return;
      }

      this.peer.on('open', () => {
        this._setStatus('waiting', 'Đang chờ người chơi thứ 2 kết nối...');
        if (this.handlers.onRoomReady) {
          this.handlers.onRoomReady(this.roomCode, this.getJoinUrl(this.roomCode));
        }
      });

      this.peer.on('connection', (conn) => {
        if (this.conn && this.conn.open) {
          conn.on('open', () => {
            conn.send({ type: 'ROOM_FULL' });
            setTimeout(() => conn.close(), 150);
          });
          return;
        }
        this._attachConnection(conn);
      });

      this.peer.on('error', (err) => {
        if (err.type === 'unavailable-id' && this._retryCount < 4) {
          this._retryCount += 1;
          this._cleanupPeerOnly();
          this._tryOpenHost();
          return;
        }
        const msg = this._friendlyError(err);
        this._setStatus('error', msg);
      });

      this.peer.on('disconnected', () => {
        if (this.status === 'waiting') {
          this._setStatus('disconnected', 'Mất kết nối máy chủ tín hiệu PeerJS.');
        }
      });
    }

    /** Join an existing Host room as Client (Player 2) */
    joinRoom(rawCode) {
      this.disconnect();
      if (typeof global.Peer === 'undefined') {
        this._setStatus('error', 'Không tải được thư viện PeerJS. Kiểm tra kết nối Internet.');
        return;
      }

      const code = String(rawCode || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');

      if (code.length < 4 || code.length > 6) {
        this._setStatus('error', 'Mã phòng không hợp lệ (cần 4–6 ký tự).');
        return;
      }

      this.role = 'client';
      this.roomCode = code;
      const targetPeerId = `${this.cfg.PEER_PREFIX}${code}`;
      this._setStatus('connecting', `Đang kết nối tới phòng ${code}...`);

      try {
        this.peer = new global.Peer(undefined, this._peerConfig());
      } catch (err) {
        this._setStatus('error', 'Lỗi khởi tạo PeerJS: ' + err.message);
        return;
      }

      this._connectTimeout = setTimeout(() => {
        if (this.status === 'connecting') {
          this._setStatus('error', `Hết thời gian kết nối tới phòng ${code}. Kiểm tra mã phòng và Wi-Fi.`);
          this.disconnect();
        }
      }, 14000);

      this.peer.on('open', () => {
        const conn = this.peer.connect(targetPeerId, { reliable: true });
        this._attachConnection(conn);
      });

      this.peer.on('error', (err) => {
        clearTimeout(this._connectTimeout);
        this._setStatus('error', this._friendlyError(err));
      });
    }

    _attachConnection(conn) {
      this.conn = conn;

      conn.on('open', () => {
        clearTimeout(this._connectTimeout);
        this._setStatus('connected', 'Đã kết nối P2P thành công!');
        this._startHeartbeat();
        if (this.handlers.onPeerConnected) {
          this.handlers.onPeerConnected(this.role);
        }
      });

      conn.on('data', (data) => {
        if (!data || typeof data !== 'object') return;

        if (data.type === 'PING') {
          this.send({ type: 'PONG', t: data.t });
          return;
        }
        if (data.type === 'PONG') {
          this.pingMs = Math.max(1, Math.round(performance.now() - data.t));
          if (this.handlers.onPing) this.handlers.onPing(this.pingMs);
          return;
        }
        if (data.type === 'ROOM_FULL') {
          clearTimeout(this._connectTimeout);
          this._setStatus('error', 'Phòng đã đủ 2 người chơi!');
          this.disconnect();
          return;
        }

        if (this.handlers.onMessage) {
          this.handlers.onMessage(data);
        }
      });

      conn.on('close', () => {
        this._stopHeartbeat();
        if (this.status === 'connected') {
          this._setStatus('disconnected', 'Đối thủ đã ngắt kết nối.');
          if (this.handlers.onPeerDisconnected) {
            this.handlers.onPeerDisconnected();
          }
        }
      });

      conn.on('error', (err) => {
        clearTimeout(this._connectTimeout);
        this._setStatus('error', 'Lỗi kết nối dữ liệu: ' + (err.message || err.type));
      });
    }

    _startHeartbeat() {
      this._stopHeartbeat();
      this._pingTimer = setInterval(() => {
        if (this.isConnected()) {
          this.send({ type: 'PING', t: performance.now() });
        }
      }, 3000);
    }

    _stopHeartbeat() {
      if (this._pingTimer) {
        clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
    }

    send(payload) {
      if (this.conn && this.conn.open) {
        try {
          this.conn.send(payload);
          return true;
        } catch (e) {
          return false;
        }
      }
      return false;
    }

    isConnected() {
      return Boolean(this.conn && this.conn.open);
    }

    _cleanupPeerOnly() {
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
        this.peer = null;
      }
    }

    disconnect() {
      clearTimeout(this._connectTimeout);
      this._stopHeartbeat();
      if (this.conn) {
        try {
          this.conn.close();
        } catch (_) {}
        this.conn = null;
      }
      this._cleanupPeerOnly();
      this.role = 'local';
      this.roomCode = '';
      this.pingMs = null;
      this.status = 'idle';
    }

    _friendlyError(err) {
      const t = err && err.type;
      if (t === 'peer-unavailable') return `Không tìm thấy phòng "${this.roomCode}". Kiểm tra lại mã phòng!`;
      if (t === 'network' || t === 'server-error') return 'Không kết nối được máy chủ PeerJS. Kiểm tra mạng Wi-Fi.';
      if (t === 'browser-incompatible') return 'Trình duyệt không hỗ trợ WebRTC.';
      return `Lỗi kết nối (${t || 'unknown'}). Vui lòng thử lại.`;
    }
  }

  NineBall.NetworkManager = NetworkManager;
})(window);
