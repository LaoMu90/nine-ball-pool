/**
 * NineBall Pool — Core Configuration & Constants
 * Canonical physics coordinates (1 unit = 10 cm, scaled 10x for Box2D precision):
 *   Table inner playing area: 12.7 x 25.4 (exact 1:2 regulation 9-foot ratio)
 *   X in [-6.35, +6.35], Y in [-12.7, +12.7]
 *   Top (-Y) = Foot Rail (Rack side), Bottom (+Y) = Head Rail (Break side)
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  const TABLE_W = 12.7;
  const TABLE_H = 25.4;
  const HALF_W = TABLE_W / 2; // 6.35
  const HALF_H = TABLE_H / 2; // 12.7

  // Slightly generous ball radius for crisp mobile readability while preserving realistic proportions
  const BALL_RADIUS = 0.36;

  // Pocket dimensions (calibrated for realistic yet enjoyable mobile play)
  const CORNER_POCKET_RADIUS = 0.68;
  const SIDE_POCKET_RADIUS = 0.64;

  // Mouth openings along rails (tuned for authentic feel & smooth mobile play)
  const CORNER_GAP = 1.02;
  const SIDE_GAP = 0.86;

  // Pocket drop centers (slightly recessed into the cushions)
  const POCKETS = [
    { id: 'TL', x: -HALF_W - 0.14, y: -HALF_H - 0.14, r: CORNER_POCKET_RADIUS, type: 'corner' },
    { id: 'TR', x:  HALF_W + 0.14, y: -HALF_H - 0.14, r: CORNER_POCKET_RADIUS, type: 'corner' },
    { id: 'ML', x: -HALF_W - 0.24, y:  0,             r: SIDE_POCKET_RADIUS,   type: 'side'   },
    { id: 'MR', x:  HALF_W + 0.24, y:  0,             r: SIDE_POCKET_RADIUS,   type: 'side'   },
    { id: 'BL', x: -HALF_W - 0.14, y:  HALF_H + 0.14, r: CORNER_POCKET_RADIUS, type: 'corner' },
    { id: 'BR', x:  HALF_W + 0.14, y:  HALF_H + 0.14, r: CORNER_POCKET_RADIUS, type: 'corner' },
  ];

  // Official WPA Pool ball colors (0 = cue ball, 1-8 = solids, 9-15 = stripes)
  const BALL_SPECS = {
    0:  { num: 0,  color: '#F8FAFC', accent: '#E2E8F0', stripe: false, label: 'Bi cái' },
    1:  { num: 1,  color: '#FACC15', accent: '#CA8A04', stripe: false, label: 'Bi 1' },
    2:  { num: 2,  color: '#2563EB', accent: '#1D4ED8', stripe: false, label: 'Bi 2' },
    3:  { num: 3,  color: '#DC2626', accent: '#991B1B', stripe: false, label: 'Bi 3' },
    4:  { num: 4,  color: '#7C3AED', accent: '#5B21B6', stripe: false, label: 'Bi 4' },
    5:  { num: 5,  color: '#F97316', accent: '#C2410C', stripe: false, label: 'Bi 5' },
    6:  { num: 6,  color: '#16A34A', accent: '#15803D', stripe: false, label: 'Bi 6' },
    7:  { num: 7,  color: '#881337', accent: '#4C0519', stripe: false, label: 'Bi 7' },
    8:  { num: 8,  color: '#18181B', accent: '#09090B', stripe: false, label: 'Bi 8' },
    9:  { num: 9,  color: '#FACC15', accent: '#CA8A04', stripe: true,  label: 'Bi 9' },
    10: { num: 10, color: '#2563EB', accent: '#1D4ED8', stripe: true,  label: 'Bi 10' },
    11: { num: 11, color: '#DC2626', accent: '#991B1B', stripe: true,  label: 'Bi 11' },
    12: { num: 12, color: '#7C3AED', accent: '#5B21B6', stripe: true,  label: 'Bi 12' },
    13: { num: 13, color: '#F97316', accent: '#C2410C', stripe: true,  label: 'Bi 13' },
    14: { num: 14, color: '#16A34A', accent: '#15803D', stripe: true,  label: 'Bi 14' },
    15: { num: 15, color: '#881337', accent: '#4C0519', stripe: true,  label: 'Bi 15' },
  };

  // Standard 52-card deck mappings for 15-Ball Card Pool (A=1, 2..10, J=11, Q=12, K=13)
  const CARD_SUITS = [
    { symbol: '♠', name: 'Bích', red: false },
    { symbol: '♥', name: 'Cơ',   red: true  },
    { symbol: '♦', name: 'Rô',   red: true  },
    { symbol: '♣', name: 'Tép',  red: false },
  ];

  const CARD_RANKS = {
    1: 'A', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7',
    8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K',
  };

  NineBall.CONFIG = {
    TABLE_W,
    TABLE_H,
    HALF_W,
    HALF_H,
    RAIL_THICKNESS: 1.45,
    BALL_RADIUS,
    CORNER_POCKET_RADIUS,
    SIDE_POCKET_RADIUS,
    CORNER_GAP,
    SIDE_GAP,
    POCKETS,
    FOOT_SPOT: { x: 0, y: -HALF_H * 0.5 }, // (0, -6.35)
    HEAD_SPOT: { x: 0, y:  HALF_H * 0.5 }, // (0, +6.35)
    HEAD_STRING_Y: HALF_H * 0.5,           // y >= +6.35 is kitchen
    BALL_SPECS,
    CARD_SUITS,
    CARD_RANKS,

    // Box2D / Physics tuning (60fps render, 6 sub-steps = 360Hz high-precision physics)
    PHYSICS: {
      FIXED_DT: 1 / 60,
      SUB_STEPS: 6,
      VELOCITY_ITERS: 16,
      POSITION_ITERS: 8,
      BALL_DENSITY: 1.0,
      BALL_RESTITUTION: 0.97,
      BALL_FRICTION: 0.025,
      CUSHION_RESTITUTION: 0.85,
      CUSHION_FRICTION: 0.06,
      // Fast tournament Simonis felt: low viscous drag + smooth Coulomb deceleration
      LINEAR_DAMPING: 0.22,
      COULOMB_DECEL: 2.55,
      STOP_SPEED: 0.09,
      MIN_SHOT_SPEED: 2.2,
      MAX_SHOT_SPEED: 54.0,
    },

    NETWORK: {
      PEER_PREFIX: 'nb9pool-v1-',
      CODE_CHARS: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
      CODE_LENGTH: 5,
      SYNC_INTERVAL_MS: 33, // ~30Hz authoritative snapshots during motion
      AIM_SYNC_MS: 50,      // ~20Hz aiming preview sync
    },
  };
})(window);
