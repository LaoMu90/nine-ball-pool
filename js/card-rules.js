/**
 * NineBall Pool — 15-Ball Secret Card Pool Rules Engine (2–6 Players)
 * Official Vietnamese Card Pool (Bi-a Bài / 15 Bóng Chia Bài):
 *  - Full 15 object balls (1..15) in triangle rack + Cue ball (0)
 *  - 2 to 6 players; initial turn order shuffled randomly by system
 *  - Subsequent rounds preserve original turn order, with previous winner shooting first
 *  - Each player dealt 1 secret card from standard 52-card deck (A=1, 2..10, J=11, Q=12, K=13)
 *  - Scratch / no ball hit / no pocket & no rail after contact => Instant Elimination (Thua luôn)
 *  - Pocket own card ball => Instant Win; pocket another player's card ball => Eliminate that player
 *  - Pocket non-matching ball => Keep shooting; valid miss => Next alive player's turn
 *  - Secret cards are NEVER exposed in public snapshots until elimination or game over
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class CardRulesEngine {
    constructor(physics) {
      this.physics = physics;
      this.cfg = NineBall.CONFIG;
      this.players = [];       // [{ slot, uid, name, photo, eliminated, wins }]
      this.secretCards = {};   // slot -> { rank, suit, red, value } (Host/Local private memory only!)
      this.revealedCards = {}; // slot -> { rank, suit, red, value } (only eliminated or on GAME_OVER)
      this.turnOrder = [];     // array of slots (shuffled once at match start, preserved on rematch)
      this.currentSlot = 1;
      this.phase = 'BREAK_PLACE'; // 'BREAK_PLACE' | 'AIM' | 'BALL_IN_HAND' | 'SHOOTING' | 'GAME_OVER'
      this.winner = null;
      this.winReason = '';
      this.roundSeq = 0;
      this.lastEvent = {
        type: 'info',
        title: 'Bi-a 15 Bóng Chia Bài',
        detail: 'Mỗi người nhận 1 lá bài bí mật (A=1, J=11, Q=12, K=13).',
        timestamp: Date.now(),
      };
    }

    /** Initialize a brand-new 2..6 player match with random turn order */
    initMatch(playerList) {
      this.players = playerList.map((p, idx) => ({
        slot: p.slot || idx + 1,
        uid: p.uid || null,
        name: p.name || `Người chơi ${idx + 1}`,
        photo: p.photo || '',
        eliminated: false,
        wins: 0,
      }));

      // Shuffle initial turn order randomly (preserved across rematches!)
      const slots = this.players.map((p) => p.slot);
      for (let i = slots.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [slots[i], slots[j]] = [slots[j], slots[i]];
      }
      this.turnOrder = slots;
      this.roundSeq = 0;

      this.startRound(this.turnOrder[0]);
    }

    /** Start a new round keeping the exact initial turnOrder; winner starts first! */
    startRound(firstSlot) {
      this.roundSeq += 1;
      this.winner = null;
      this.winReason = '';
      this.revealedCards = {};
      this.phase = 'BREAK_PLACE';

      for (const p of this.players) {
        p.eliminated = false;
      }

      const validFirst = this.turnOrder.includes(firstSlot) ? firstSlot : this.turnOrder[0];
      this.currentSlot = validFirst;

      this._dealSecretCards();

      const starter = this.getPlayer(this.currentSlot);
      const orderStr = this.turnOrder.map((s) => this.getPlayer(s).name).join(' → ');
      this.lastEvent = {
        type: 'info',
        title: `Ván ${this.roundSeq} • ${starter ? starter.name : 'P1'} đánh đầu!`,
        detail: `Thứ tự lượt: ${orderStr}`,
        timestamp: Date.now(),
      };
    }

    /**
     * Draw 1 random secret card per player from a standard 52-card deck
     * (4 suits x 13 ranks: A=1 .. K=13), guaranteeing distinct ball numbers (1..13)
     * across the 2..6 players so no two players collide on the same target ball.
     */
    _dealSecretCards() {
      const { CARD_SUITS, CARD_RANKS } = this.cfg;
      // Build full 52-card deck and Fisher-Yates shuffle
      const deck = [];
      for (let v = 1; v <= 13; v++) {
        for (const s of CARD_SUITS) {
          deck.push({
            value: v,
            rank: CARD_RANKS[v],
            suit: s.symbol,
            red: s.red,
          });
        }
      }
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }

      this.secretCards = {};
      const usedValues = new Set();
      for (const p of this.players) {
        const card = deck.find((c) => !usedValues.has(c.value));
        if (card) {
          usedValues.add(card.value);
          this.secretCards[p.slot] = { ...card };
        }
      }
    }

    getPlayer(slot) {
      return this.players.find((p) => p.slot === slot) || null;
    }

    getPlayerByUid(uid) {
      if (!uid) return null;
      return this.players.find((p) => p.uid === uid) || null;
    }

    getAlivePlayers() {
      return this.turnOrder
        .map((s) => this.getPlayer(s))
        .filter((p) => p && !p.eliminated);
    }

    getNextAliveSlot(afterSlot) {
      const n = this.turnOrder.length;
      if (n === 0) return 1;
      const idx = Math.max(0, this.turnOrder.indexOf(afterSlot));
      for (let step = 1; step <= n; step++) {
        const candSlot = this.turnOrder[(idx + step) % n];
        const p = this.getPlayer(candSlot);
        if (p && !p.eliminated) return candSlot;
      }
      return afterSlot;
    }

    /** Retrieve private card for a specific slot (used only for local owner / Firebase secret doc) */
    getPrivateCard(slot) {
      const c = this.secretCards[slot];
      return c ? { ...c } : null;
    }

    onShotStarted() {
      this.phase = 'SHOOTING';
    }

    _revealAllCards() {
      for (const p of this.players) {
        if (this.secretCards[p.slot]) {
          this.revealedCards[p.slot] = { ...this.secretCards[p.slot] };
        }
      }
    }

    /**
     * Evaluate exact 15-Ball Secret Card Pool rules after all balls come to rest.
     */
    evaluateShot(telemetry) {
      const shooter = this.getPlayer(this.currentSlot);
      if (!shooter) return this.lastEvent;

      const pocketed = telemetry.pocketedOrder || [];
      const cuePocketed = pocketed.includes(0);
      const objectPocketed = pocketed.filter((id) => id >= 1 && id <= 15);
      const anyObjectPocketed = objectPocketed.length > 0;
      const firstHit = telemetry.firstBallHit;
      const cushionAfterContact = Boolean(telemetry.cushionAfterFirstBall);

      // ---- CHECK INSTANT-LOSS FOULS ----
      let foulReason = null;
      if (cuePocketed) {
        foulReason = 'Bi cái rơi xuống lỗ (Scratch)';
      } else if (firstHit === null) {
        foulReason = 'Đánh không chạm bất kỳ bi mục tiêu nào';
      } else if (!anyObjectPocketed && !cushionAfterContact) {
        foulReason = 'Không ăn bi và không có bi nào chạm băng';
      }

      if (foulReason) {
        shooter.eliminated = true;
        if (this.secretCards[shooter.slot]) {
          this.revealedCards[shooter.slot] = { ...this.secretCards[shooter.slot] };
        }

        // Respawn cue ball safely if scratched
        if (cuePocketed) {
          const safePos = this.physics.findSafeCuePlacement(
            this.physics.cfg.HEAD_SPOT.x,
            this.physics.cfg.HEAD_SPOT.y,
            false
          );
          this.physics.placeBall(0, safePos.x, safePos.y, false);
        }

        const alive = this.getAlivePlayers();
        if (alive.length <= 1) {
          const champ = alive[0] || shooter;
          champ.wins += 1;
          this.winner = champ.slot;
          this.winReason = `${shooter.name} bị xử thua (${foulReason}) — ${champ.name} là người trụ lại cuối cùng!`;
          this.phase = 'GAME_OVER';
          this._revealAllCards();
          this.lastEvent = {
            type: 'win',
            title: `🏆 ${champ.name} CHIẾN THẮNG!`,
            detail: this.winReason,
            foul: true,
            timestamp: Date.now(),
          };
          return this.lastEvent;
        }

        const nextSlot = this.getNextAliveSlot(shooter.slot);
        const nextPlayer = this.getPlayer(nextSlot);
        this.currentSlot = nextSlot;
        this.phase = cuePocketed ? 'BALL_IN_HAND' : 'AIM';

        const cardInfo = this.secretCards[shooter.slot]
          ? ` (Bài: ${this.secretCards[shooter.slot].rank}${this.secretCards[shooter.slot].suit} = #${this.secretCards[shooter.slot].value})`
          : '';
        this.lastEvent = {
          type: 'foul',
          title: `💀 ${shooter.name} THUA LUÔN!`,
          detail: `${foulReason}${cardInfo}. Tới lượt ${nextPlayer ? nextPlayer.name : 'tiếp theo'}!`,
          foul: true,
          timestamp: Date.now(),
        };
        return this.lastEvent;
      }

      // ---- LEGAL SHOT: CHECK POCKETED OBJECT BALLS ----
      if (anyObjectPocketed) {
        const shooterCard = this.secretCards[shooter.slot];
        const eliminatedOthers = [];

        for (const ballId of objectPocketed) {
          // 1. Pocketed OWN card ball -> Instant Win!
          if (shooterCard && ballId === shooterCard.value) {
            shooter.wins += 1;
            this.winner = shooter.slot;
            this.winReason = `${shooter.name} ăn trúng bi bài của mình: ${shooterCard.rank}${shooterCard.suit} (Bi #${ballId})!`;
            this.phase = 'GAME_OVER';
            this._revealAllCards();
            this.lastEvent = {
              type: 'win',
              title: `🏆 ${shooter.name} THẮNG LUÔN!`,
              detail: this.winReason,
              foul: false,
              timestamp: Date.now(),
            };
            return this.lastEvent;
          }

          // 2. Pocketed ANOTHER alive player's card ball -> Eliminate that player!
          for (const other of this.players) {
            if (other.slot === shooter.slot || other.eliminated) continue;
            const otherCard = this.secretCards[other.slot];
            if (otherCard && ballId === otherCard.value) {
              other.eliminated = true;
              this.revealedCards[other.slot] = { ...otherCard };
              eliminatedOthers.push({
                name: other.name,
                ballId,
                cardLabel: `${otherCard.rank}${otherCard.suit}`,
              });
            }
          }
        }

        // Check if eliminating others left only the shooter alive!
        const alive = this.getAlivePlayers();
        if (alive.length <= 1) {
          const champ = alive[0] || shooter;
          champ.wins += 1;
          this.winner = champ.slot;
          const elimNames = eliminatedOthers.map((e) => `${e.name} (${e.cardLabel})`).join(', ');
          this.winReason = `${shooter.name} loại ${elimNames} và trở thành người sống sót duy nhất!`;
          this.phase = 'GAME_OVER';
          this._revealAllCards();
          this.lastEvent = {
            type: 'win',
            title: `🏆 ${champ.name} CHIẾN THẮNG!`,
            detail: this.winReason,
            foul: false,
            timestamp: Date.now(),
          };
          return this.lastEvent;
        }

        // Otherwise shooter keeps shooting!
        this.phase = 'AIM';
        const ballList = objectPocketed.map((n) => `#${n}`).join(', ');
        if (eliminatedOthers.length > 0) {
          const elimText = eliminatedOthers
            .map((e) => `${e.name} (bài ${e.cardLabel} = #${e.ballId})`)
            .join(', ');
          this.lastEvent = {
            type: 'warning',
            title: `💥 LOẠI ${eliminatedOthers.map((e) => e.name).join(', ')}!`,
            detail: `Ăn bi ${ballList} trúng bài của ${elimText}! ${shooter.name} được bắn tiếp!`,
            foul: false,
            timestamp: Date.now(),
          };
        } else {
          this.lastEvent = {
            type: 'good',
            title: `Vào bi ${ballList} — Bắn tiếp!`,
            detail: `Không trùng bài của ai. ${shooter.name} tiếp tục lượt đánh!`,
            foul: false,
            timestamp: Date.now(),
          };
        }
        return this.lastEvent;
      }

      // ---- LEGAL SHOT, NO BALL POCKETED -> LOSE TURN ----
      const nextSlot = this.getNextAliveSlot(shooter.slot);
      const nextPlayer = this.getPlayer(nextSlot);
      this.currentSlot = nextSlot;
      this.phase = 'AIM';

      this.lastEvent = {
        type: 'info',
        title: `Đổi lượt — ${nextPlayer ? nextPlayer.name : 'Người kế tiếp'}`,
        detail: `${shooter.name} đánh không vào lỗ. Tới lượt ${nextPlayer ? nextPlayer.name : 'tiếp theo'}.`,
        foul: false,
        timestamp: Date.now(),
      };
      return this.lastEvent;
    }

    /**
     * Public state snapshot for Firestore / network sync.
     * NEVER includes secretCards of living players! Only includes revealedCards.
     */
    getPublicSnapshot() {
      return {
        roundSeq: this.roundSeq,
        turnOrder: this.turnOrder.slice(),
        currentSlot: this.currentSlot,
        phase: this.phase,
        winner: this.winner,
        winReason: this.winReason,
        lastEvent: this.lastEvent,
        revealedCards: { ...this.revealedCards },
        players: this.players.map((p) => ({
          slot: p.slot,
          uid: p.uid,
          name: p.name,
          photo: p.photo,
          eliminated: Boolean(p.eliminated),
          wins: Number(p.wins) || 0,
        })),
      };
    }

    applyPublicSnapshot(s) {
      if (!s) return;
      this.roundSeq = s.roundSeq || 1;
      this.turnOrder = Array.isArray(s.turnOrder) ? s.turnOrder.slice() : [];
      this.currentSlot = s.currentSlot || 1;
      this.phase = s.phase || 'AIM';
      this.winner = s.winner !== undefined ? s.winner : null;
      this.winReason = s.winReason || '';
      if (s.lastEvent) this.lastEvent = s.lastEvent;
      this.revealedCards = s.revealedCards ? { ...s.revealedCards } : {};
      if (Array.isArray(s.players)) {
        this.players = s.players.map((p) => ({ ...p }));
      }
    }
  }

  NineBall.CardRulesEngine = CardRulesEngine;
})(window);
