import * as THREE from '../lib/three.module.min.js';
import { CrazySDK } from './sdk.js';

const IS_NATIVE_CAPACITOR = Boolean(window.Capacitor?.isNativePlatform?.());
const IS_LOCAL_HOST =
  !IS_NATIVE_CAPACITOR &&
  (location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1' ||
    location.protocol === 'file:');
if (IS_NATIVE_CAPACITOR || (IS_LOCAL_HOST && new URLSearchParams(location.search).has('ios'))) {
  document.body.classList.add('ios-native');
}

// Signal CrazyGames SDK that loading has started
CrazySDK.loadingStart();

const loadingScreenEl = document.getElementById('loading-screen');
const loadBarFillEl = document.getElementById('load-bar-fill');
const loadingStatusEl = document.getElementById('loading-status');
const sysToastEl = document.getElementById('sys-toast');
let sysToastTimer = null;

function setLoadingProgress(pct, msg) {
  if (loadBarFillEl) loadBarFillEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  if (loadingStatusEl && msg) loadingStatusEl.textContent = msg;
}

function showSysToast(msg, duration = 3500) {
  if (!sysToastEl) return;
  sysToastEl.textContent = msg;
  sysToastEl.style.display = 'block';
  if (sysToastTimer) clearTimeout(sysToastTimer);
  sysToastTimer = setTimeout(() => {
    sysToastEl.style.display = 'none';
  }, duration);
}

setLoadingProgress(40, 'Building 3D Cargo Hub...');

// =====================================================================
// AUDIO & USER SETTINGS (Synced with CrazyGames Platform Mute & Cloud Save)
// =====================================================================
const SETTINGS_STORAGE_KEY = 'cargo_empire_settings_v1';
const userSettings = { muted: false, lowGfx: false };

function loadUserSettings() {
  try {
    const raw = CrazySDK.storage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (typeof p?.muted === 'boolean') userSettings.muted = p.muted;
      if (typeof p?.lowGfx === 'boolean') userSettings.lowGfx = p.lowGfx;
    }
  } catch {}
}
function saveUserSettings() {
  try {
    CrazySDK.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(userSettings));
  } catch {}
}
loadUserSettings();

const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;
let audioUnlocked = false;

function isAudioMuted() {
  return (
    userSettings.muted ||
    CrazySDK.platformMuted ||
    (typeof state !== 'undefined' && (state.adActive || state.paused)) ||
    document.hidden
  );
}

function syncAudioContextState() {
  CrazySDK.syncAdAudioMuted?.(userSettings.muted || CrazySDK.platformMuted);
  if (!audioCtx) return;
  try {
    if (isAudioMuted()) {
      if (audioCtx.state === 'running') audioCtx.suspend().catch(() => {});
    } else if (audioUnlocked) {
      if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    }
  } catch {}
}

function unlockAudioOnce() {
  audioUnlocked = true;
  if (!audioCtx && AudioCtx) {
    try { audioCtx = new AudioCtx(); } catch {}
  }
  syncAudioContextState();
}
window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
window.addEventListener('touchstart', unlockAudioOnce, { passive: true });
window.addEventListener('touchend', unlockAudioOnce, { passive: true });
window.addEventListener('keydown', unlockAudioOnce, { once: true, passive: true });

let _isRestoringSave = false;
function playTone(freq, duration = 0.08, type = 'sine', vol = 0.12) {
  if (_isRestoringSave || isAudioMuted()) return; // never play sound during save replay, mute, pause, or ads
  try {
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch {}
}

function playFanfare() {
  if (_isRestoringSave) return;
  CrazySDK.hapticImpact?.('medium');
  if (isAudioMuted()) return;
  [523, 659, 784, 1046].forEach((f, i) => {
    setTimeout(() => playTone(f, 0.16, 'triangle', 0.11), i * 70);
  });
}

// =====================================================================
// CONFIG & STATE
// =====================================================================
const VEHICLE_TIERS = [
  { name: 'Bicycle', cap: 2, speed: 5.2, pay: 9, color: '#ef4444', upgradeCost: 130, autoDepart: 2.0 },
  { name: 'Motorcycle', cap: 4, speed: 7.6, pay: 20, color: '#f59e0b', upgradeCost: 350, autoDepart: 2.6 },
  { name: 'Delivery Van', cap: 7, speed: 9.8, pay: 35, color: '#3b82f6', upgradeCost: 780, autoDepart: 3.2 },
  { name: 'Cargo Truck', cap: 12, speed: 12.2, pay: 54, color: '#8b5cf6', upgradeCost: 0, autoDepart: 3.8 },
];

// =====================================================================
// PRODUCTION CONFIG (100% Final Release Balance when Debug Mode is OFF)
// =====================================================================
const PROD_CONFIG = Object.freeze({
  startingCash: 40,
  firstBillDelay: 100,  // 100s before first operating bill
  billInterval: 100,    // 100s operating expense cycle
  timeScale: 1.0,
  customerPatience: 18,
  waitingCapacity: 3,
  customerSpawnMult: 1.0,
  playerSpeedMult: 1.0,
  disableBills: false,
  autoCollectCash: false,
  startMaxed: false,
});

// =====================================================================
// SERIALIZED DEBUG CONFIG (Schema-Driven, Persisted in localStorage)
// =====================================================================
const DEBUG_STORAGE_KEY = 'cargo_empire_debug_v1';
const DEBUG_SCHEMA = [
  { key: 'enabled', label: 'Debug Mode Enabled', type: 'bool', default: false },
  { key: 'startingCash', label: 'Starting Cash ($)', type: 'number', min: 0, max: 999999, step: 500, default: 50000 },
  { key: 'timeScale', label: 'Time Scale', type: 'range', min: 0.5, max: 8, step: 0.5, suffix: 'x', default: 2.5, live: true },
  { key: 'billInterval', label: 'Bill Interval (s)', type: 'number', min: 5, max: 300, step: 5, default: 20, live: true },
  { key: 'disableBills', label: 'Disable Bills', type: 'bool', default: false, live: true },
  { key: 'customerSpawnMult', label: 'Customer Flow Mult', type: 'range', min: 0.5, max: 5, step: 0.5, suffix: 'x', default: 1.5, live: true },
  { key: 'playerSpeedMult', label: 'Player Speed Mult', type: 'range', min: 1, max: 3, step: 0.25, suffix: 'x', default: 1.5, live: true },
  { key: 'autoCollectCash', label: 'Auto-Collect Desk Cash', type: 'bool', default: false, live: true },
  { key: 'startMaxed', label: 'Start Maxed Facility', type: 'bool', default: false },
];

function getDefaultDebugConfig() {
  const obj = {};
  DEBUG_SCHEMA.forEach((f) => (obj[f.key] = f.default));
  return obj;
}

function loadDebugConfig() {
  const cfg = getDefaultDebugConfig();
  try {
    const raw = localStorage.getItem(DEBUG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      DEBUG_SCHEMA.forEach((f) => {
        if (parsed[f.key] !== undefined) cfg[f.key] = parsed[f.key];
      });
    }
  } catch {}
  if (new URLSearchParams(location.search).has('debug')) cfg.enabled = true;
  if (new URLSearchParams(location.search).has('normal')) cfg.enabled = false;
  return cfg;
}

function saveDebugConfig(cfg) {
  try {
    localStorage.setItem(DEBUG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {}
}

const debugConfig = loadDebugConfig();
const IS_DEBUG_MODE = IS_LOCAL_HOST && Boolean(debugConfig.enabled);
const ACTIVE_CFG = IS_DEBUG_MODE ? debugConfig : PROD_CONFIG;

const BILL_INTERVAL = ACTIVE_CFG.billInterval;
const BILL_GRACE = 8;
const BANKRUPT_GRACE = 25; // 25s high-stakes recovery window before insolvency!
const VEHICLE_UPKEEP = [14, 28, 50, 88]; // Fuel & maintenance per vehicle tier
const EXTRA_BAY_RENT = 28; // Additional dock bay lease per extra domestic courier beyond 1st
const AD_CAMPAIGNS = [
  { id: 0, name: 'No Ads (Organic Only)', minLv: 1, setupCost: 0, duration: 0, flowBoost: 0, baseFee: 0, perCustomerFee: 0 },
  { id: 1, name: 'Local Flyers', minLv: 2, setupCost: 75, duration: 60, flowBoost: 0.55, baseFee: 42, perCustomerFee: 7 },
  { id: 2, name: 'Social Media Ads', minLv: 6, setupCost: 320, duration: 90, flowBoost: 1.05, baseFee: 120, perCustomerFee: 13 },
  { id: 3, name: 'City Billboards & TV', minLv: 14, setupCost: 1150, duration: 120, flowBoost: 1.65, baseFee: 280, perCustomerFee: 22 },
];
const DAY_DURATION = 90; // 90 seconds per in-game day
const CASH_AD_COOLDOWN = 75;
const SPEED_AD_DURATION = 45;
const WHEEL_FREE_COOLDOWN = 180;
const INTL_UNLOCK_COST = 15000;
const HELPER_CAP = 2;
const COURIER_AUTO_DEPART = 2.0; // fallback; each vehicle tier defines its own ideal autoDepart delay
const LOAD_RADIUS = 2.1;
const PAD_RADIUS = 0.95; // Comfortable trigger radius so floor pads always respond reliably!
const PAD_GRACE_TIME = 0.16;  // Brief walk-over grace so running past a pad never starts charging
const PAD_CHARGE_TIME = 0.90; // Smooth radial hold-to-buy fill duration (Arcade Idle best practice!)
const PLAYER_SPEED_MAX_LV = 5;
const PLAYER_SPEED_COSTS = [0, 75, 180, 400, 850];
const PLAYER_SPEED_VALUES = [6.5, 7.3, 8.1, 9.0, 10.0];

// Road lanes (vehicles never overlap each other or parked vehicles)
const LANE_OUT_Z = 8.8;
const LANE_IN_Z = 6.6;
const ROAD_EXIT_X = 14;

let skinStateReady = false;
const state = {
  cash: ACTIVE_CFG.startingCash,
  carry: [],
  maxCarry: 4,
  playerSpeedLevel: 1,      // 1..5 = Player Walk Speed upgrades!
  speedMultiplier: 1,
  speedBoostTimer: 0,
  timeScale: ACTIVE_CFG.timeScale,
  billTimer: IS_DEBUG_MODE ? ACTIVE_CFG.billInterval : PROD_CONFIG.firstBillDelay,
  pendingBill: 0,
  billGraceTimer: 0,
  adActive: false,
  paused: false,
  cashAdCooldown: 0,
  helperUnlocked: false,
  clerkUnlocked: false,     // Cargo Receptionist behind drop counter!
  clerkLevel: 0,            // 0 = not hired, 1..5 = Clerk speed, weigh & tip levels!
  staffLevel: 1,            // 1..5 = Speed, Carry Cap & Receptionist efficiency for ALL staff!
  conveyorUnlocked: false,
  conveyorLevel: 0, // 0 = not built, 1..5 = Conveyor Speed & Capacity levels!
  deskLevel: 1,     // 1..5 = Drop Counter & Table Capacity + Weighing Speed levels!
  eastExpanded: false,
  northExpanded: false,
  line2Unlocked: false,
  autoLoaderUnlocked: false,
  megaScannerUnlocked: false,
  shippedCount: 0,
  waitingCapacity: PROD_CONFIG.waitingCapacity,
  customerPatience: PROD_CONFIG.customerPatience,
  satisfaction: 75,          // 10..100% — grows with happy drop-offs, drops when customers leave
  brandValue: 30,            // 0..100 — starts at Local (1.5★) so players feel the climb to Iconic (5★)!
  brandTierIdx: 1,           // 0: Poor, 1: Local, 2: Trusted, 3: Famous, 4: Iconic
  happyStreak: 0,            // consecutive happy customers served -> combo bonus tips!
  adTier: 0,                 // 0 = Off, 1 = Flyers, 2 = Social Media, 3 = Billboards & TV
  adTimer: 0,                // remaining duration (s) of active Business Ad campaign
  gameDay: 1,                // in-game Day counter (advances every DAY_DURATION seconds)
  dayTimer: 0,               // elapsed seconds within current in-game day
  rushDay: false,            // Every 3rd day (Day 3, 6, 9...): 50% OFF Rush Day -> huge crowds, half earnings!
  adCustomersAttracted: 0,   // tracked per billing cycle for per-customer ad fee!
  intlUnlocked: false,       // Adjacent International Cargo plot purchased at Endgame!
  intlConveyorUnlocked: false,
  intlConveyorLevel: 0,      // 0 = not built, 1..3 = Customs X-Ray Belt levels!
  intlClerkUnlocked: false,
  intlClerkLevel: 0,        // 0 = not hired, 1..3 = Customs Clerk levels!
  intlHelperUnlocked: false,
  intlHelper2Unlocked: false,
  intlAutoLoaderUnlocked: false,
  intlDeskLevel: 1,
  activeShop: 'domestic',
  wheelCooldown: 0,
  wheelSpinning: false,
  achievementsUnlocked: [],
  achievementsClaimed: [],
  debtTimer: BANKRUPT_GRACE,
  wasInDebt: false,
  bankrupt: false,
  bankruptReason: '',
  // Live P&L & Run Analytics for intuitive cash-flow feedback + Bankruptcy Post-Mortem
  cycleRevenue: 0,
  lastCycleRevenue: 0,
  lastCycleBill: 0,
  totalEarned: 0,
  totalBillsPaid: 0,
  peakCash: ACTIVE_CFG.startingCash,
  lostCustomers: 0,
  lastPurchaseLabel: '',
  lastPurchaseTime: -999,
  lastPurchaseCost: 0,
  purchaseLog: [],
};

function getBrandTierIndex(bv) {
  if (bv >= 85) return 4;
  if (bv >= 65) return 3;
  if (bv >= 45) return 2;
  if (bv >= 25) return 1;
  return 0;
}

function getBrandTierLabel(bv) {
  const idx = getBrandTierIndex(bv);
  return ['📉 Poor', '🥉 Local', '🥈 Trusted', '🥇 Famous', '👑 Iconic'][idx];
}

function getBrandPriceMultiplier() {
  const mults = [0.82, 1.0, 1.14, 1.28, 1.44];
  return mults[getBrandTierIndex(state.brandValue)];
}

function checkBrandTierMilestone() {
  const nextIdx = getBrandTierIndex(state.brandValue);
  if (nextIdx > state.brandTierIdx) {
    state.brandTierIdx = nextIdx;
    const names = ['Poor', '🥉 LOCAL', '🥈 TRUSTED (+14% $)', '🥇 FAMOUS (+28% $)', '👑 ICONIC (+44% $)'];
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.8, 0)), `⭐ ${names[nextIdx]}!`, '#fde047');
    spawnBurst(player.position.x, 1.5, player.position.z, '#fde047', 22);
    playFanfare();
    if (nextIdx >= 2) CrazySDK.happytime();
  } else if (nextIdx < state.brandTierIdx) {
    state.brandTierIdx = nextIdx;
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.6, 0)), `📉 ${getBrandTierLabel(state.brandValue)}`, '#f87171');
  }
}

let lastBrandFace = '';
let lastBrandPct = -1;
let lastBrandStarKey = '';
const brandFaceEl = document.getElementById('brand-face');
const brandStarsEl = document.getElementById('brand-stars');
const brandBarEl = document.getElementById('brand-bar-fill');
function updateBrandVisuals() {
  const sat = state.satisfaction;
  const face = sat >= 85 ? '😍' : sat >= 65 ? '😄' : sat >= 45 ? '🙂' : sat >= 28 ? '😟' : '😡';
  if (brandFaceEl && face !== lastBrandFace) {
    brandFaceEl.textContent = face;
    brandFaceEl.classList.remove('pop');
    brandFaceEl.classList.add('pop');
    lastBrandFace = face;
  }
  const pct = Math.round(Math.max(3, state.brandValue));
  if (brandBarEl && pct !== lastBrandPct) {
    lastBrandPct = pct;
    brandBarEl.style.width = `${pct}%`;
  }
  if (brandStarsEl) {
    const stars = Math.round((state.brandValue / 100) * 10) / 2;
    const key = String(stars);
    if (key !== lastBrandStarKey) {
      lastBrandStarKey = key;
      const children = brandStarsEl.children;
      for (let i = 0; i < children.length; i++) {
        const cls = stars >= i + 1 ? 'on' : stars >= i + 0.5 ? 'half' : '';
        if (children[i].className !== cls) children[i].className = cls;
      }
    }
  }
}

function updateBrandValue(dt) {
  // Subtle passive momentum; real growth comes from serving customers fast & keeping streaks!
  if (state.satisfaction >= 72) {
    state.brandValue = Math.min(100, state.brandValue + (state.satisfaction - 68) * 0.005 * dt);
  } else if (state.satisfaction < 48) {
    state.brandValue = Math.max(0, state.brandValue - (48 - state.satisfaction) * 0.028 * dt);
  }
  checkBrandTierMilestone();
}

function getActiveConveyorSlots() {
  let slots = state.conveyorUnlocked ? 1 : 0;
  if (typeof dockBranches !== 'undefined' && Array.isArray(dockBranches)) {
    slots += dockBranches.filter((b) => b.active).length;
  }
  return slots;
}

// Counts genuine fleet & physical facility scale (excluding idle staff/belt upgrades so hiring overhead doesn't give free hidden revenue!)
function calcFleetPower() {
  let fp = 0;
  if (typeof couriers !== 'undefined') couriers.forEach((c) => (fp += c.tier + 1));
  if (state.eastExpanded) fp += 2;
  if (state.northExpanded) fp += 3;
  if (state.intlUnlocked) {
    fp += 2;
    if (typeof intlCouriers !== 'undefined') intlCouriers.forEach((c) => (fp += c.tier + 1));
  }
  return Math.max(1, fp);
}

const recentShipments = []; // timestamps (elapsed) of shipped boxes for live dispatch-speed demand scaling
function getOrganicFlow() {
  const cutoff = elapsed - 30;
  while (recentShipments.length > 0 && recentShipments[0] < cutoff) recentShipments.shift();
  const fp = calcFleetPower();
  // Flow scales with genuine Fleet/Facility capacity + Brand Value + Active Conveyor Slots + Dispatch Speed
  const lvFactor = 1.0 + Math.min(0.45, Math.max(0, fp - 1) * 0.020);
  const brandFactor = 0.55 + (state.brandValue / 100) * 1.05;
  const conveyorFactor = 1.0 + getActiveConveyorSlots() * 0.14;
  const dispatchFactor = 1.0 + Math.min(0.22, recentShipments.length * 0.016);
  return Math.min(3.2, lvFactor * brandFactor * conveyorFactor * dispatchFactor);
}

function getRushDayPayMult() {
  return state.rushDay ? 0.5 : 1.0;
}

function getRushDayPatienceMult() {
  return state.rushDay ? 1.45 : 1.0; // +45% patience pool on 50% OFF Rush Days!
}

function getRushDayDecayMult() {
  return state.rushDay ? 0.85 : 1.0; // 15% slower patience drain during Rush Day crowds
}

function getDemandMultiplier() {
  const organic = getOrganicFlow();
  const adBoost = AD_CAMPAIGNS[state.adTier]?.flowBoost || 0;
  const speedBonus = state.speedMultiplier > 1 ? 0.25 : 0;
  const rushMult = state.rushDay ? 2.4 : 1.0;
  return (organic + adBoost + speedBonus) * rushMult;
}

function getEconomyScale() {
  const lv = typeof couriers !== 'undefined' ? calcFleetLevel() : 1;
  const base = 1 + Math.max(0, lv - 1) * 0.3 + Math.pow(Math.max(0, lv - 1), 1.55) * 0.055;
  return base * (state.intlUnlocked ? 1.35 : 1);
}

function getAdCashReward() {
  const raw = 55 * getEconomyScale();
  const step = raw >= 1000 ? 50 : 10;
  return Math.max(60, Math.round(raw / step) * step);
}

function getPlayerBaseSpeed() {
  return PLAYER_SPEED_VALUES[Math.min(PLAYER_SPEED_VALUES.length - 1, Math.max(0, state.playerSpeedLevel - 1))];
}

const bounds = { minX: -10.5, maxX: 10.5, minZ: -8.5, maxZ: 5.2 };
const camTarget = { y: 15.5, z: 14.5 };

// =====================================================================
// DOM
// =====================================================================
const cashEl = document.getElementById('cash-display');
const cashPillEl = document.getElementById('cash-pill');
const debtWarningEl = document.getElementById('debt-warning');
const debtTextEl = document.getElementById('debt-text');
const debtMeterFillEl = document.getElementById('debt-meter-fill');
const bankruptModal = document.getElementById('bankrupt-modal');
const bankruptMetaEl = document.getElementById('bankrupt-meta');
const bankruptReasonEl = document.getElementById('bankrupt-reason');
const bankruptStatsEl = document.getElementById('bankrupt-stats');
const bankruptDiagnosisEl = document.getElementById('bankrupt-diagnosis');
const btnBailoutAd = document.getElementById('btn-bailout-ad');
const btnRestartGame = document.getElementById('btn-restart-game');
const carryEl = document.getElementById('carry-display');
const expensesPillEl = document.getElementById('expenses-pill');
const cyclePnlEl = document.getElementById('cycle-pnl');
const billTimerEl = document.getElementById('bill-timer');
const fleetLevelEl = document.getElementById('fleet-level');
const dayPillEl = document.getElementById('day-pill');
const dayDisplayEl = document.getElementById('day-display');
const shippedEl = document.getElementById('shipped-display');
const btnAchievements = document.getElementById('btn-achievements');
const achBadgeEl = document.getElementById('ach-badge');
const achModal = document.getElementById('ach-modal');
const btnAchClose = document.getElementById('btn-ach-close');
const btnAchClaimAll = document.getElementById('btn-ach-claim-all');
const achSummaryEl = document.getElementById('ach-summary');
const achListEl = document.getElementById('ach-list');
const achToastEl = document.getElementById('ach-toast');
const satEl = document.getElementById('sat-display');
const brandEl = document.getElementById('brand-display');
const demandEl = document.getElementById('demand-display');
const promoBadgeEl = document.getElementById('promo-badge');
const btnPromo = document.getElementById('btn-promo');
const promoModal = document.getElementById('promo-modal');
const btnPromoClose = document.getElementById('btn-promo-close');
const promoListEl = document.getElementById('promo-list');
const btnSkins = document.getElementById('btn-skins');
const skinModal = document.getElementById('skin-modal');
const btnSkinClose = document.getElementById('btn-skin-close');
const skinListEl = document.getElementById('skin-list');
const skinTabBtns = document.querySelectorAll('.skin-tab');
const shopTabsEl = document.getElementById('shop-tabs');
const tabDomesticBtn = document.getElementById('tab-domestic');
const tabIntlBtn = document.getElementById('tab-intl');
const intlModal = document.getElementById('intl-modal');
const btnIntlClose = document.getElementById('btn-intl-close');
const btnBuyIntl = document.getElementById('btn-buy-intl');
const wheelBadgeEl = document.getElementById('wheel-badge');
const btnWheel = document.getElementById('btn-wheel');
const wheelModal = document.getElementById('wheel-modal');
const btnWheelClose = document.getElementById('btn-wheel-close');
const btnSpinFree = document.getElementById('btn-spin-free');
const btnSpinAd = document.getElementById('btn-spin-ad');
const wheelCanvas = document.getElementById('wheel-canvas');
const wheelResultEl = document.getElementById('wheel-result');
const billBanner = document.getElementById('bill-banner');
const billText = document.getElementById('bill-text');
const billBreakdownEl = document.getElementById('bill-breakdown');
const btnPayBill = document.getElementById('btn-pay-bill');
const btnAdBill = document.getElementById('btn-ad-bill');
const upkeepEl = document.getElementById('upkeep-display');
const upkeepDetailEl = document.getElementById('upkeep-detail');
const btnAdSpeed = document.getElementById('btn-ad-speed');
const btnAdCash = document.getElementById('btn-ad-cash');

// Only touch the DOM when a value actually changes
const domCache = new Map();
function setText(el, text) {
  if (domCache.get(el) === text) return;
  domCache.set(el, text);
  el.textContent = text;
}
function setHTML(el, html) {
  if (domCache.get(el) === html) return;
  domCache.set(el, html);
  el.innerHTML = html;
}

const BILL_COST_MULT = 0.8; // -20% global operating bill reduction
function calcExpenseBreakdown() {
  const lv = calcFleetLevel();
  const extraBays = typeof couriers !== 'undefined' ? Math.max(0, couriers.length - 1) : 0;
  const rawRent =
    30 +
    (state.eastExpanded ? 280 : 0) +
    (state.northExpanded ? 580 : 0) +
    (state.intlUnlocked ? 680 : 0) +
    extraBays * EXTRA_BAY_RENT +
    Math.floor(lv * 5);
  let rawFleet = 0;
  couriers.forEach((c) => (rawFleet += VEHICLE_UPKEEP[c.tier] || 14));
  if (typeof intlCouriers !== 'undefined') {
    intlCouriers.forEach((c) => (rawFleet += Math.round((VEHICLE_UPKEEP[c.tier] || 14) * 2.2)));
  }
  const helperCount =
    (helperNPC ? 1 : 0) +
    (typeof extraHelpers !== 'undefined' ? extraHelpers.length : 0) +
    (state.intlHelperUnlocked ? 1 : 0) +
    (state.intlHelper2Unlocked ? 1 : 0);
  const helperCost = helperCount * (105 + (state.staffLevel - 1) * 38);
  const clerkCost =
    (state.clerkUnlocked ? 95 + Math.max(0, state.clerkLevel - 1) * 48 : 0) +
    (state.intlClerkUnlocked ? 130 + Math.max(0, state.intlClerkLevel - 1) * 65 : 0);
  const rawStaff = helperCost + clerkCost;
  const rawUtilities =
    12 +
    (state.conveyorUnlocked ? 92 + Math.max(0, state.conveyorLevel - 1) * 58 : 0) +
    (state.line2Unlocked ? 95 : 0) +
    (state.autoLoaderUnlocked ? 175 : 0) +
    (state.megaScannerUnlocked ? 240 : 0) +
    (state.intlConveyorUnlocked ? 160 + Math.max(0, state.intlConveyorLevel - 1) * 85 : 0) +
    (state.intlAutoLoaderUnlocked ? 240 : 0) +
    Math.max(0, state.waitingCapacity - 3) * 3;
  const adCamp = AD_CAMPAIGNS[state.adTier] || AD_CAMPAIGNS[0];
  const rawAds = adCamp.baseFee + state.adCustomersAttracted * adCamp.perCustomerFee;
  const rent = Math.round(rawRent * BILL_COST_MULT);
  const fleet = Math.round(rawFleet * BILL_COST_MULT);
  const staff = Math.round(rawStaff * BILL_COST_MULT);
  const utilities = Math.round(rawUtilities * BILL_COST_MULT);
  const ads = Math.round(rawAds * BILL_COST_MULT);
  return { rent, fleet, staff, utilities, ads, adCount: state.adCustomersAttracted, total: rent + fleet + staff + utilities + ads };
}

function getBillingInterval() {
  if (IS_DEBUG_MODE) return Math.max(5, Number(debugConfig.billInterval) || 20);
  return PROD_CONFIG.billInterval;
}

function calcBillAmount() {
  return calcExpenseBreakdown().total;
}

function calcFleetLevel() {
  let lv = 0;
  couriers.forEach((c) => (lv += c.tier + 1));
  if (state.conveyorUnlocked) lv += Math.max(1, state.conveyorLevel);
  lv += Math.max(0, state.deskLevel - 1);
  if (state.helperUnlocked) lv += 1;
  if (state.clerkUnlocked) lv += Math.max(1, state.clerkLevel);
  lv += Math.max(0, state.staffLevel - 1);
  if (state.eastExpanded) lv += 2;
  if (state.line2Unlocked) lv += 2;
  if (state.northExpanded) lv += 3;
  if (state.autoLoaderUnlocked) lv += 2;
  if (state.megaScannerUnlocked) lv += 2;
  if (state.intlUnlocked) {
    lv += 2;
    if (typeof intlCouriers !== 'undefined') intlCouriers.forEach((c) => (lv += c.tier + 1));
    if (state.intlConveyorUnlocked) lv += Math.max(1, state.intlConveyorLevel);
    if (state.intlClerkUnlocked) lv += Math.max(1, state.intlClerkLevel);
    if (state.intlHelperUnlocked) lv += 1;
    if (state.intlHelper2Unlocked) lv += 1;
    if (state.intlAutoLoaderUnlocked) lv += 2;
    lv += Math.max(0, state.intlDeskLevel - 1);
  }
  return Math.max(1, lv);
}

function updateHUD() {
  const cashInt = Math.trunc(state.cash);
  setText(cashEl, `${cashInt < 0 ? '-' : ''}$${Math.abs(cashInt).toLocaleString('en-US')}`);
  if (cashPillEl) cashPillEl.classList.toggle('debt', cashInt < 0);
  if (debtWarningEl) {
    const showDebt = cashInt < 0 && !state.bankrupt;
    debtWarningEl.style.display = showDebt ? 'flex' : 'none';
    if (showDebt) {
      const limit = getBankruptcyLimit();
      if (debtTextEl) {
        setText(debtTextEl, `⚠️ IN DEBT! Limit: -$${Math.abs(limit).toLocaleString('en-US')} • ⏱️ ${Math.ceil(state.debtTimer)}s`);
      }
      if (debtMeterFillEl) {
        const pct = Math.min(100, Math.round((Math.abs(state.cash) / Math.abs(limit)) * 100));
        debtMeterFillEl.style.width = `${pct}%`;
      }
    }
  }
  setText(carryEl, `${state.carry.length} / ${state.maxCarry}`);
  setText(billTimerEl, state.pendingBill > 0 ? 'DUE!' : `${Math.ceil(state.billTimer)}s`);
  if (fleetLevelEl) setText(fleetLevelEl, String(calcFleetLevel()));
  if (dayDisplayEl) {
    const prog = state.dayTimer / DAY_DURATION;
    const icon = state.rushDay ? '🔥' : prog < 0.25 ? '🌅' : prog < 0.6 ? '☀️' : prog < 0.85 ? '🌇' : '🌆';
    setText(dayDisplayEl, state.rushDay ? `${icon} Day ${state.gameDay} • 50% RUSH!` : `${icon} Day ${state.gameDay}`);
    if (dayPillEl) dayPillEl.classList.toggle('rush-day', state.rushDay);
  }
  if (typeof checkShopDesignEvolution === 'function') checkShopDesignEvolution();
  if (shippedEl) setText(shippedEl, String(state.shippedCount));
  if (typeof ACHIEVEMENTS !== 'undefined' && achBadgeEl && btnAchievements) {
    const unclaimed = state.achievementsUnlocked.filter((id) => !state.achievementsClaimed.includes(id)).length;
    setText(achBadgeEl, unclaimed > 0 ? `[${unclaimed} NEW!]` : `[${state.achievementsUnlocked.length}/${ACHIEVEMENTS.length}]`);
    btnAchievements.classList.toggle('has-claim', unclaimed > 0);
  }
  if (satEl) setText(satEl, `${Math.round(state.satisfaction)}%`);
  if (brandEl) setText(brandEl, getBrandTierLabel(state.brandValue));
  updateBrandVisuals();
  if (demandEl) setText(demandEl, `${getDemandMultiplier().toFixed(1)}x`);
  // Unlock International Cargo tab once both Domestic expansions are built (or Fleet Lv. 26+)
  const canUnlockIntl = state.intlUnlocked || (state.eastExpanded && state.northExpanded) || calcFleetLevel() >= 26;
  if (shopTabsEl) {
    shopTabsEl.style.display = canUnlockIntl ? 'flex' : 'none';
  }
  if (tabIntlBtn && state.intlUnlocked) {
    setText(tabIntlBtn, '✈️ Intl. Cargo');
    tabIntlBtn.classList.remove('intl-new');
  }
  if (btnBuyIntl) {
    btnBuyIntl.disabled = state.cash < INTL_UNLOCK_COST || state.intlUnlocked;
    setText(btnBuyIntl, `🏗️ Buy Adjacent Plot ($${INTL_UNLOCK_COST.toLocaleString('en-US')})`);
  }
  if (promoBadgeEl) {
    setText(promoBadgeEl, state.adTier > 0 ? `[${Math.ceil(state.adTimer)}s]` : '[OFF]');
  }
  if (wheelBadgeEl) setText(wheelBadgeEl, state.wheelCooldown > 0 ? `${Math.ceil(state.wheelCooldown)}s` : '[FREE]');
  if (btnSpinFree) {
    btnSpinFree.disabled = state.wheelCooldown > 0 || state.wheelSpinning || state.adActive;
    setText(btnSpinFree, state.wheelCooldown > 0 ? `⏳ FREE (${Math.ceil(state.wheelCooldown)}s)` : '🎰 SPIN FREE');
  }
  if (btnSpinAd) btnSpinAd.disabled = state.wheelSpinning || state.adActive;

  const exp = calcExpenseBreakdown();
  if (upkeepEl) setText(upkeepEl, `-$${exp.total}`);
  if (upkeepDetailEl) setText(upkeepDetailEl, `🏠$${exp.rent} 🚚$${exp.fleet} 👷$${exp.staff} ⚡$${exp.utilities} 📣$${exp.ads}`);
  if (cyclePnlEl) {
    const earnedNow = Math.round(state.cycleRevenue);
    const netNow = earnedNow - exp.total;
    const netSign = netNow >= 0 ? `+$${netNow}` : `-$${Math.abs(netNow)}`;
    setText(cyclePnlEl, `📈 Cycle: +$${earnedNow} (${netSign} net)`);
    const cls = netNow >= Math.max(25, exp.total * 0.25) ? 'cycle-pnl good' : netNow >= 0 ? 'cycle-pnl tight' : 'cycle-pnl loss';
    if (cyclePnlEl.className !== cls) cyclePnlEl.className = cls;
  }
  if (expensesPillEl) {
    const deskAvail = (typeof CASH_DESK !== 'undefined' ? CASH_DESK.amount : 0) + (typeof INTL_CASH_DESK !== 'undefined' ? INTL_CASH_DESK.amount : 0);
    const billSoonAndShort = state.pendingBill > 0 || (state.billTimer <= 20 && state.cash + deskAvail < exp.total);
    expensesPillEl.classList.toggle('bill-risk', billSoonAndShort && !state.bankrupt);
  }

  if (state.pendingBill > 0) {
    setText(billText, `🧾 Operating Expenses Due: -$${state.pendingBill} (auto-pay in ${Math.ceil(state.billGraceTimer)}s)`);
    if (billBreakdownEl && state.pendingBreakdown) {
      const b = state.pendingBreakdown;
      setText(
        billBreakdownEl,
        `🏠 Rent: $${b.rent} • 🚚 Fleet: $${b.fleet} • 👷 Staff: $${b.staff} • ⚡ Utilities: $${b.utilities} • 📣 Ads: $${b.ads} (${b.adCount} cust)`
      );
    }
  }

  if (state.speedBoostTimer > 0) {
    setHTML(btnAdSpeed, `⚡ 2x Speed Active (${Math.ceil(state.speedBoostTimer)}s)`);
    btnAdSpeed.disabled = true;
  } else {
    setHTML(btnAdSpeed, `⚡ 2x Fleet Speed (${SPEED_AD_DURATION}s) <span style="font-size:11px; opacity:0.9;">[AD]</span>`);
    btnAdSpeed.disabled = state.adActive;
  }

  const adCashVal = getAdCashReward();
  const adCashStr = adCashVal.toLocaleString('en-US');
  if (state.cashAdCooldown > 0) {
    setHTML(btnAdCash, `💰 +$${adCashStr} Cash (${Math.ceil(state.cashAdCooldown)}s)`);
    btnAdCash.disabled = true;
  } else {
    setHTML(btnAdCash, `💰 +$${adCashStr} Cash <span style="font-size:11px; opacity:0.9;">[AD]</span>`);
    btnAdCash.disabled = state.adActive;
  }
  btnAdBill.disabled = state.adActive;
}

// =====================================================================
// SCENE
// =====================================================================
const scene = new THREE.Scene();
scene.background = new THREE.Color('#7cc4fa');
scene.fog = new THREE.Fog('#93d5fd', 34, 68);

const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.1, 120);
camera.position.set(0, 15.5, 14.5);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // Manual throttled shadow refresh (20 Hz) cuts shadow pass GPU work by 67%!
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

// Prevent right-click context menu on the game canvas
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  showSysToast('⚠️ Graphics context paused — restoring...', 3000);
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  showSysToast('✅ Graphics restored!', 2000);
});

scene.add(new THREE.HemisphereLight('#e0f2fe', '#64748b', 1.05));
const dirLight = new THREE.DirectionalLight('#fffaf0', 1.2);
dirLight.position.set(12, 22, 12);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(512, 512);
dirLight.shadow.bias = -0.0008;
dirLight.shadow.camera.left = -22;
dirLight.shadow.camera.right = 22;
dirLight.shadow.camera.top = 16;
dirLight.shadow.camera.bottom = -16;
dirLight.shadow.camera.near = 6;
dirLight.shadow.camera.far = 48;
scene.add(dirLight);

let forceRenderStaticFrame = true;
function applyGraphicsQuality(lowGfx) {
  userSettings.lowGfx = Boolean(lowGfx);
  renderer.setPixelRatio(userSettings.lowGfx ? 1 : Math.min(window.devicePixelRatio || 1, IS_NATIVE_CAPACITOR ? 1.5 : 1.25));
  renderer.shadowMap.enabled = !userSettings.lowGfx;
  dirLight.castShadow = !userSettings.lowGfx;
  renderer.shadowMap.needsUpdate = true;
  forceRenderStaticFrame = true;
}
applyGraphicsQuality(userSettings.lowGfx);

function freezeStaticTree(root, includeRoot = true) {
  if (!root) return;
  if (includeRoot) {
    root.matrixAutoUpdate = false;
    root.updateMatrix();
  }
  root.traverse((obj) => {
    if (!includeRoot && obj === root) return;
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
  });
}

// Soft 3D fluffy clouds in the upper sky (shared geometry & material = minimal draw overhead)
const clouds = [];
const CLOUD_MAT = new THREE.MeshLambertMaterial({ color: '#ffffff' });
const CLOUD_GEO = new THREE.SphereGeometry(1, 10, 8);
function createCloud(x, y, z, scale = 1) {
  const g = new THREE.Group();
  const puffs = [
    [0, 0, 0, 1.3],
    [-1.1, -0.2, 0.1, 0.95],
    [1.15, -0.15, -0.1, 1.0],
    [0.35, 0.45, 0.15, 0.85],
    [-0.5, 0.35, -0.1, 0.78],
  ];
  puffs.forEach(([px, py, pz, r]) => {
    const m = new THREE.Mesh(CLOUD_GEO, CLOUD_MAT);
    m.scale.setScalar(r);
    m.position.set(px, py, pz);
    g.add(m);
  });
  g.position.set(x, y, z);
  g.scale.setScalar(scale);
  scene.add(g);
  clouds.push(g);
}
createCloud(-14, 11, -22, 1.35);
createCloud(-2, 13, -26, 1.6);
createCloud(12, 11.5, -23, 1.45);
createCloud(24, 10.5, -20, 1.2);
createCloud(-24, 10, -18, 1.15);

const _floatVec = new THREE.Vector3();
let activeFloatingTexts = 0;
function spawnFloatingText(worldPos, text, color = '#86efac') {
  if (_isRestoringSave || activeFloatingTexts >= 14) return; // silent during save restore & capped during bursts
  _floatVec.copy(worldPos).project(camera);
  const el = document.createElement('div');
  el.className = 'floating-text';
  el.textContent = text;
  el.style.left = `${(_floatVec.x * 0.5 + 0.5) * window.innerWidth}px`;
  el.style.top = `${(-_floatVec.y * 0.5 + 0.5) * window.innerHeight}px`;
  el.style.color = color;
  document.body.appendChild(el);
  activeFloatingTexts++;
  setTimeout(() => {
    el.remove();
    activeFloatingTexts = Math.max(0, activeFloatingTexts - 1);
  }, 950);
}

// =====================================================================
// SHARED RESOURCES (Lambert/Phong fast shaders — 4x faster than PBR Standard!)
// =====================================================================
const matCache = new Map();
function getMat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!matCache.has(key)) {
    const { roughness, metalness, ...cleanOpts } = opts;
    const isShiny = (metalness || 0) >= 0.28 || (roughness !== undefined && roughness <= 0.22);
    const mat = isShiny
      ? new THREE.MeshPhongMaterial({ color, shininess: metalness >= 0.45 ? 90 : 48, ...cleanOpts })
      : new THREE.MeshLambertMaterial({ color, ...cleanOpts });
    matCache.set(key, mat);
  }
  return matCache.get(key);
}

function createCardboardTexture(isExpress = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (isExpress) {
    const grad = ctx.createLinearGradient(0, 0, 128, 128);
    grad.addColorStop(0, '#fef08a');
    grad.addColorStop(0.5, '#facc15');
    grad.addColorStop(1, '#eab308');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(54, 0, 20, 128);
    ctx.strokeStyle = '#ca8a04';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, 122, 122);
    // Star/bolt emblem
    ctx.fillStyle = '#fffbeb';
    ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★', 64, 66);
  } else {
    ctx.fillStyle = '#cfa06b';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#a87946';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, 122, 122);
    // Packing tape strip
    ctx.fillStyle = '#b4834e';
    ctx.fillRect(54, 0, 20, 128);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(56, 0, 5, 128);
    // Tiny white shipping label
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(16, 18, 30, 22);
    ctx.fillStyle = '#334155';
    ctx.fillRect(20, 23, 22, 3);
    ctx.fillRect(20, 29, 16, 3);
    ctx.fillRect(20, 34, 20, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const BOX_GEO = new THREE.BoxGeometry(0.46, 0.36, 0.46);
const BOX_MATS = {
  normal: new THREE.MeshLambertMaterial({ map: createCardboardTexture(false) }),
  express: new THREE.MeshLambertMaterial({
    map: createCardboardTexture(true),
    emissive: '#f59e0b',
    emissiveIntensity: 0.35,
  }),
};
// Reusable box mesh pool — eliminates GC spikes during heavy conveyor & courier throughput!
const BOX_POOL = [];
function createBoxMesh(type = 'normal') {
  const mat = BOX_MATS[type] || BOX_MATS.normal;
  let m = BOX_POOL.pop();
  if (m) {
    m.material = mat;
    m.scale.set(1, 1, 1);
    m.rotation.set(0, 0, 0);
    m.position.set(0, 0, 0);
    m.visible = true;
    return m;
  }
  m = new THREE.Mesh(BOX_GEO, mat);
  m.receiveShadow = true;
  return m;
}
function releaseBoxMesh(m) {
  if (!m) return;
  if (m.parent) m.parent.remove(m);
  if (BOX_POOL.length < 180) BOX_POOL.push(m);
}

function createStudTextures(baseColor, studColor, repeatX, repeatY) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(15,23,42,0.06)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 126, 126);

  // Deepened baked micro-AO drop shadow under each LEGO stud (0 extra GPU draw calls!)
  ctx.fillStyle = 'rgba(15,23,42,0.24)';
  ctx.beginPath();
  ctx.arc(67, 69, 31, 0, Math.PI * 2);
  ctx.fill();

  // Stud body with subtle 3D plastic gradient
  const grad = ctx.createRadialGradient(54, 52, 6, 64, 64, 30);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.28, studColor);
  grad.addColorStop(1, baseColor);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(64, 64, 28, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(15,23,42,0.14)';
  ctx.lineWidth = 2;
  ctx.stroke();

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeatX, repeatY);
  map.anisotropy = 2;
  return { map, bumpMap: null };
}

function createBeltTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#27303f';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#3b475c';
  ctx.fillRect(0, 0, 16, 128);
  ctx.fillStyle = '#1e2532';
  ctx.fillRect(16, 0, 6, 128);
  // Subtle direction chevron
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(52, 34);
  ctx.lineTo(80, 64);
  ctx.lineTo(52, 94);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 1);
  return tex;
}

function createHazardTexture(repeatX = 12) {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(28, 0);
  ctx.lineTo(0, 28);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(64, 0);
  ctx.lineTo(64, 28);
  ctx.lineTo(28, 64);
  ctx.lineTo(0, 64);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, 1);
  return tex;
}

function createDockSignTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 256, 72);
  ctx.fillStyle = '#1e293b';
  ctx.font = 'bold 40px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 38);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Celebratory 3D sparkle/coin burst particles (zero material leaks + capped pool!)
const burstParticles = [];
const PARTICLE_GEO = new THREE.BoxGeometry(0.22, 0.22, 0.22);
const burstMatCache = new Map();
const MAX_BURST_PARTICLES = 64;
function getBurstMat(color) {
  let mat = burstMatCache.get(color);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({ color });
    burstMatCache.set(color, mat);
  }
  return mat;
}
function spawnBurst(x, y, z, color = '#facc15', count = 16) {
  if (_isRestoringSave) return;
  const mat = getBurstMat(color);
  const spawnCount = Math.min(count, 16);
  for (let i = 0; i < spawnCount; i++) {
    if (burstParticles.length >= MAX_BURST_PARTICLES) {
      const oldest = burstParticles.shift();
      scene.remove(oldest.mesh);
    }
    const m = new THREE.Mesh(PARTICLE_GEO, mat);
    m.position.set(x, y, z);
    const angle = (Math.PI * 2 * i) / spawnCount + Math.random() * 0.4;
    const spd = 2.2 + Math.random() * 3.5;
    scene.add(m);
    burstParticles.push({
      mesh: m,
      vx: Math.cos(angle) * spd,
      vy: 4.5 + Math.random() * 3.5,
      vz: Math.sin(angle) * spd,
      life: 0.78 + Math.random() * 0.3,
    });
  }
}

function updateBursts(dt) {
  for (let i = burstParticles.length - 1; i >= 0; i--) {
    const p = burstParticles[i];
    p.life -= dt;
    if (p.life <= 0) {
      scene.remove(p.mesh);
      burstParticles.splice(i, 1);
      continue;
    }
    p.vy -= 12 * dt;
    p.mesh.position.x += p.vx * dt;
    p.mesh.position.y = Math.max(0.1, p.mesh.position.y + p.vy * dt);
    p.mesh.position.z += p.vz * dt;
    p.mesh.rotation.x += 6 * dt;
    p.mesh.rotation.y += 8 * dt;
    p.mesh.scale.setScalar(Math.min(1, p.life * 1.4));
  }
}

// =====================================================================
// ENVIRONMENT (Dynamic LEGO-brick Warehouse, Grass, Road, Docks, Racks)
// =====================================================================
// Surrounding studded green LEGO grass baseplate (wide enough for Domestic + Adjacent Intl Plot!)
const grassTex = createStudTextures('#22c55e', '#4ade80', 150, 90);
const grass = new THREE.Mesh(
  new THREE.PlaneGeometry(165, 95),
  new THREE.MeshLambertMaterial({ map: grassTex.map })
);
grass.rotation.x = -Math.PI / 2;
grass.position.set(16, -0.05, -4);
grass.receiveShadow = true;
grass.updateMatrix();
grass.matrixAutoUpdate = false;
scene.add(grass);

// Asphalt road (wide enough for Domestic Docks 1-5 + Adjacent International Docks!)
const road = new THREE.Mesh(new THREE.PlaneGeometry(130, 5.4), getMat('#3b4454', { roughness: 0.88 }));
road.rotation.x = -Math.PI / 2;
road.position.set(20, 0.015, 7.9);
road.receiveShadow = true;
road.updateMatrix();
road.matrixAutoUpdate = false;
scene.add(road);

// Batch all 38 road dashes into 1 single InstancedMesh draw call!
const dashMat = new THREE.MeshBasicMaterial({ color: '#f8fafc' });
const dashGeo = new THREE.PlaneGeometry(1.4, 0.14);
{
  const dashCount = Math.floor((74 - -30) / 2.8) + 1;
  const dashInst = new THREE.InstancedMesh(dashGeo, dashMat, dashCount);
  const dObj = new THREE.Object3D();
  dObj.rotation.x = -Math.PI / 2;
  let idx = 0;
  for (let x = -30; x <= 74 && idx < dashCount; x += 2.8, idx++) {
    dObj.position.set(x, 0.025, 7.85);
    dObj.updateMatrix();
    dashInst.setMatrixAt(idx, dObj.matrix);
  }
  dashInst.instanceMatrix.needsUpdate = true;
  dashInst.matrixAutoUpdate = false;
  dashInst.updateMatrix();
  scene.add(dashInst);
}

const wallWhiteMat = getMat('#e2e8f0', { roughness: 0.35 });
const wallBlueMat = getMat('#2563eb', { roughness: 0.32 });
const wallStudGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.08, 10);
const bollardMat = getMat('#facc15', { roughness: 0.35 });
const bollardGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.72, 10);
const bayLineGeo = new THREE.PlaneGeometry(0.12, 2.6);

const warehouseShellGroup = new THREE.Group();
scene.add(warehouseShellGroup);
let shellPopTimer = 0;

const SHOP_TIER_NAMES = [
  'Starter Depot',
  'Modern Express Hub',
  'Regional HQ',
  'High-Tech Mega Center',
  'Luxury Gold Empire',
];
let lastShopDesignTier = 0;

function getShopDesignTier() {
  let lv = 1;
  try { lv = calcFleetLevel(); } catch {}
  if (state.eastExpanded && state.northExpanded && (state.megaScannerUnlocked || state.intlUnlocked || lv >= 28)) return 4;
  if (state.northExpanded || lv >= 20) return 3;
  if (state.eastExpanded || lv >= 12) return 2;
  if (state.conveyorUnlocked || lv >= 5) return 1;
  return 0;
}

function checkShopDesignEvolution() {
  const tier = getShopDesignTier();
  if (tier > lastShopDesignTier) {
    lastShopDesignTier = tier;
    rebuildWarehouseShell(true);
    if (!IS_SELFTEST && elapsed > 0.5) {
      spawnBurst(player.position.x, 1.8, player.position.z, '#fde047', 26);
      spawnFloatingText(
        player.position.clone().add(new THREE.Vector3(0, 2.5, 0)),
        `✨ ${SHOP_TIER_NAMES[tier].toUpperCase()}!`,
        '#fde047'
      );
      playFanfare();
    }
  }
}

function createMarqueeSignTexture(text, bg = '#0f172a', accent = '#facc15') {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 96);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 504, 88);
  ctx.fillStyle = accent;
  ctx.font = '900 42px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const _studDummy = new THREE.Object3D();
function addLegoWallTo(parent, x, z, w, h, d, addStudsAlongX = true, trimMatOverride = null) {
  const g = new THREE.Group();
  const trimMat = trimMatOverride || wallBlueMat;
  const main = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallWhiteMat);
  main.position.y = h / 2;
  main.castShadow = true;
  main.receiveShadow = true;
  g.add(main);

  const topTrim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, 0.24, d + 0.04), trimMat);
  topTrim.position.y = h + 0.12;
  g.add(topTrim);

  const botTrim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, 0.26, d + 0.04), trimMat);
  botTrim.position.y = 0.13;
  g.add(botTrim);

  const len = addStudsAlongX ? w : d;
  const count = Math.floor(len / 0.65);
  if (count > 0) {
    // InstancedMesh batches all wall studs into 1 single draw call instead of 20-65 separate meshes!
    const inst = new THREE.InstancedMesh(wallStudGeo, trimMat, count);
    for (let i = 0; i < count; i++) {
      const offset = -len / 2 + 0.35 + i * 0.65;
      _studDummy.position.set(addStudsAlongX ? offset : 0, h + 0.27, addStudsAlongX ? 0 : offset);
      _studDummy.rotation.set(0, 0, 0);
      _studDummy.scale.set(1, 1, 1);
      _studDummy.updateMatrix();
      inst.setMatrixAt(i, _studDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    g.add(inst);
  }
  g.position.set(x, 0, z);
  parent.add(g);
}

function addStorageRackTo(parent, x, z, rotY = 0) {
  const g = new THREE.Group();
  const postMat = getMat('#2563eb', { roughness: 0.4 });
  const shelfMat = getMat('#d9b382', { roughness: 0.7 });
  const postGeo = new THREE.BoxGeometry(0.12, 2.1, 0.12);
  [[-1.0, -0.35], [1.0, -0.35], [-1.0, 0.35], [1.0, 0.35]].forEach(([px, pz]) => {
    const p = new THREE.Mesh(postGeo, postMat);
    p.position.set(px, 1.05, pz);
    g.add(p);
  });
  [0.55, 1.25, 1.95].forEach((sy, level) => {
    const s = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.08, 0.8), shelfMat);
    s.position.y = sy;
    s.receiveShadow = true;
    g.add(s);
    for (let i = 0; i < 3; i++) {
      if (level === 2 && i === 1) continue;
      const box = createBoxMesh('normal');
      box.scale.setScalar(0.88);
      box.position.set(-0.62 + i * 0.62, sy + 0.2, 0);
      g.add(box);
    }
  });
  g.position.set(x, 0, z);
  g.rotation.y = rotY;
  parent.add(g);
}

function addPalletStackTo(parent, x, z) {
  const g = new THREE.Group();
  const pallet = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.14, 1.1), getMat('#b4834e', { roughness: 0.75 }));
  pallet.position.y = 0.07;
  pallet.receiveShadow = true;
  g.add(pallet);
  [[-0.3, 0.32, -0.22], [0.3, 0.32, -0.22], [-0.3, 0.32, 0.24], [0.3, 0.32, 0.24], [0, 0.68, 0]].forEach(([bx, by, bz]) => {
    const b = createBoxMesh('normal');
    b.position.set(bx, by, bz);
    g.add(b);
  });
  g.position.set(x, 0, z);
  parent.add(g);
}

// =====================================================================
// CHEAP BAKED AMBIENT OCCLUSION (Contact Decals + Wall-to-Floor Crevice AO)
// Zero post-processing passes — ~0.1ms GPU cost, 60 FPS on any device!
// =====================================================================
const AO_QUAD_GEO = new THREE.PlaneGeometry(1, 1);

function createAOBlobMat(opacity = 0.38) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
  g.addColorStop(0, `rgba(15,23,42,${opacity})`);
  g.addColorStop(0.55, `rgba(15,23,42,${(opacity * 0.45).toFixed(2)})`);
  g.addColorStop(1, 'rgba(15,23,42,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  return new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
}

function createAORectMat(opacity = 0.3) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  // Soft feathered rounded-box contact shadow
  for (let i = 0; i < 10; i++) {
    const pad = i * 1.8;
    ctx.fillStyle = `rgba(15,23,42,${(opacity * 0.14).toFixed(3)})`;
    drawRoundRect(ctx, pad, pad, 64 - pad * 2, 64 - pad * 2, 10);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  return new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
}

function createAOWallStripMat(opacity = 0.3) {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, `rgba(15,23,42,${opacity})`);
  g.addColorStop(0.35, `rgba(15,23,42,${(opacity * 0.38).toFixed(2)})`);
  g.addColorStop(1, 'rgba(15,23,42,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 64);
  const tex = new THREE.CanvasTexture(c);
  return new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
}

const AO_CHAR_MAT = createAOBlobMat(0.36);
const AO_VEH_MAT = createAOBlobMat(0.46);
const AO_RECT_MAT = createAORectMat(0.32);
const AO_WALL_MAT = createAOWallStripMat(0.32);

function addWallCreviceAO(parent, x, z, len, depth, rotY = 0) {
  const m = new THREE.Mesh(AO_QUAD_GEO, AO_WALL_MAT);
  m.rotation.order = 'YXZ';
  m.rotation.x = -Math.PI / 2;
  m.rotation.y = rotY;
  m.scale.set(len, depth, 1);
  m.position.set(x, 0.012, z);
  parent.add(m);
}

const SHARED_GEOS_SET = new Set([AO_QUAD_GEO, BOX_GEO, PARTICLE_GEO]);
function disposeGroupChildren(grp) {
  while (grp.children.length > 0) {
    const child = grp.children[0];
    child.traverse((obj) => {
      if (obj.geometry && !SHARED_GEOS_SET.has(obj.geometry) && obj.geometry !== wallStudGeo) {
        obj.geometry.dispose();
      }
      if (obj.userData?.disposeMat && obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        if (obj.material.bumpMap) obj.material.bumpMap.dispose();
        obj.material.dispose();
      }
    });
    grp.remove(child);
  }
}

function rebuildWarehouseShell(animatePop = false) {
  disposeGroupChildren(warehouseShellGroup);

  const minX = -20.5; // Expanded West wing for up to 15 seated customers in the Waiting Area!
  const maxX = state.eastExpanded ? 22 : 12;
  const minZ = state.northExpanded ? -17 : -10;
  const maxZ = 5.4;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;

  // Update player bounds & camera framing smoothly
  bounds.minX = minX + 1.5;
  bounds.maxX = state.intlUnlocked ? 52.2 : maxX - 1.5;
  bounds.minZ = minZ + 1.5;
  camTarget.y = 15.5 + (state.eastExpanded ? 2.5 : 0) + (state.northExpanded ? 2.5 : 0);
  camTarget.z = 14.5 + (state.eastExpanded ? 2.5 : 0) + (state.northExpanded ? 2.5 : 0);

  const designTier = getShopDesignTier();
  const floorPalettes = [
    ['#94a3b8', '#adbac9'], // Tier 0: Humble grey
    ['#aab8c9', '#c4d1df'], // Tier 1: Bright studio grey
    ['#cbd5e1', '#dde6f0'], // Tier 2: Sleek slate silver
    ['#dde6f0', '#f1f5f9'], // Tier 3: Designer bright pearl
    ['#e8eef5', '#ffffff'], // Tier 4: Luxury pearl-marble
  ];
  const trimPalettes = [
    wallBlueMat,
    getMat('#0284c7', { roughness: 0.28, metalness: 0.08 }),
    getMat('#f59e0b', { roughness: 0.28, metalness: 0.2 }),
    getMat('#4f46e5', { roughness: 0.25, metalness: 0.25 }),
    getMat('#eab308', { roughness: 0.18, metalness: 0.65 }),
  ];
  const tierTrimMat = trimPalettes[designTier] || wallBlueMat;
  const [fBase, fStud] = floorPalettes[designTier] || floorPalettes[0];

  // Studded clean LEGO interior floor (evolves brighter & cleaner per tier!)
  const floorTex = createStudTextures(fBase, fStud, Math.round(w * 1.08), Math.round(d * 1.08));
  const floorMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshLambertMaterial({ map: floorTex.map })
  );
  floorMesh.userData.disposeMat = true;
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(cx, 0, cz);
  floorMesh.receiveShadow = true;
  warehouseShellGroup.add(floorMesh);

  // Cheap baked Wall-to-Floor Crevice AO along all 4 interior wall bases!
  const aoDepth = 0.95;
  addWallCreviceAO(warehouseShellGroup, cx, minZ + 0.15 + aoDepth / 2, w, aoDepth, 0);               // North wall crease
  addWallCreviceAO(warehouseShellGroup, minX + 0.15 + aoDepth / 2, cz, d, aoDepth, Math.PI / 2);    // West wall crease
  addWallCreviceAO(warehouseShellGroup, maxX - 0.15 - aoDepth / 2, cz, d, aoDepth, -Math.PI / 2);   // East wall crease
  addWallCreviceAO(warehouseShellGroup, cx, maxZ - 0.22 - aoDepth / 2, w, aoDepth * 0.7, Math.PI);  // Front wall crease

  // Concrete apron
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(w + 2, 2.2),
    getMat(designTier >= 3 ? '#e2e8f0' : '#cbd5e1', { roughness: 0.65 })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(cx, 0.005, maxZ);
  apron.receiveShadow = true;
  warehouseShellGroup.add(apron);

  // Outer walls — clean & rack-free, with tier-upgraded trim color & studs!
  addLegoWallTo(warehouseShellGroup, cx, minZ - 0.1, w + 0.4, 2.7, 0.5, true, tierTrimMat);
  addLegoWallTo(warehouseShellGroup, minX - 0.1, cz, 0.5, 2.5, d, false, tierTrimMat);
  if (state.intlUnlocked && state.eastExpanded) {
    // Split East wall around z=0 to open a gold-trimmed connecting archway to International Cargo Hub!
    const northLen = Math.max(0.5, -2.1 - minZ);
    const southLen = Math.max(0.5, maxZ - 2.1);
    addLegoWallTo(warehouseShellGroup, maxX + 0.1, (minZ + -2.1) / 2, 0.5, 2.5, northLen, false, tierTrimMat);
    addLegoWallTo(warehouseShellGroup, maxX + 0.1, (2.1 + maxZ) / 2, 0.5, 2.5, southLen, false, tierTrimMat);
    const intlArchMat = getMat('#f59e0b', { roughness: 0.25, metalness: 0.35 });
    const intlBeam = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.46, 4.4), wallWhiteMat);
    intlBeam.position.set(maxX + 0.1, 2.32, 0);
    const intlBeamTop = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.18, 4.46), intlArchMat);
    intlBeamTop.position.set(maxX + 0.1, 2.64, 0);
    const intlArchSign = new THREE.Mesh(
      new THREE.PlaneGeometry(2.4, 0.42),
      new THREE.MeshBasicMaterial({ map: createDockSignTexture('INTL →') })
    );
    intlArchSign.rotation.y = -Math.PI / 2;
    intlArchSign.position.set(maxX - 0.2, 2.32, 0);
    warehouseShellGroup.add(intlBeam, intlBeamTop, intlArchSign);
  } else {
    addLegoWallTo(warehouseShellGroup, maxX + 0.1, cz, 0.5, 2.5, d, false, tierTrimMat);
  }
  addLegoWallTo(warehouseShellGroup, -15.55, maxZ, 9.9, 2.1, 0.45, true, tierTrimMat);
  addLegoWallTo(warehouseShellGroup, -5.9, maxZ, 3.0, 2.1, 0.45, true, tierTrimMat);
  addLegoWallTo(warehouseShellGroup, -0.6, maxZ, 1.2, 2.1, 0.45, true, tierTrimMat);

  // Tier 1+: Warm overhead LED light strips on back wall + glowing portal strips
  if (designTier >= 1) {
    const ledColor = designTier >= 4 ? '#fde047' : designTier >= 3 ? '#22d3ee' : designTier >= 2 ? '#fbbf24' : '#e0f2fe';
    const ledMat = new THREE.MeshStandardMaterial({ color: ledColor, emissive: ledColor, emissiveIntensity: 1.4, roughness: 0.2 });
    for (let lx = minX + 4.0; lx < maxX - 3.0; lx += 7.5) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.1, 0.1), ledMat);
      strip.position.set(lx, 2.48, minZ + 0.22);
      warehouseShellGroup.add(strip);
    }
    const entLed = new THREE.Mesh(
      new THREE.BoxGeometry(3.0, 0.08, 0.08),
      new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 1.3 })
    );
    entLed.position.set(-9.0, 1.78, maxZ + 0.24);
    const exitLed = new THREE.Mesh(
      new THREE.BoxGeometry(3.0, 0.08, 0.08),
      new THREE.MeshStandardMaterial({ color: '#fb923c', emissive: '#f97316', emissiveIntensity: 1.3 })
    );
    exitLed.position.set(-2.8, 1.78, maxZ + 0.24);
    warehouseShellGroup.add(entLed, exitLed);
  }

  // Tier 2+: Frosted skylight windows on back wall & outdoor landscaped trees + streetlamps!
  if (designTier >= 2) {
    const winFrameMat = designTier >= 4 ? tierTrimMat : getMat('#334155', { roughness: 0.35, metalness: 0.4 });
    const winGlassMat = new THREE.MeshStandardMaterial({ color: '#bae6fd', emissive: '#38bdf8', emissiveIntensity: 0.35, roughness: 0.12, metalness: 0.35 });
    for (let wx = minX + 5.5; wx < maxX - 4.0; wx += 9.5) {
      // Skip directly behind TV (-0.6) and paintings (-3.4, 1.9)
      if (wx > -5.0 && wx < 3.5) continue;
      const wf = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.9, 0.09), winFrameMat);
      wf.position.set(wx, 1.55, minZ + 0.2);
      const wg = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 0.66), winGlassMat);
      wg.position.set(wx, 1.55, minZ + 0.26);
      warehouseShellGroup.add(wf, wg);
    }
    // Exterior decorative LEGO shrubs & modern streetlamps along front sidewalk grass
    const lampPoleMat = getMat('#1e293b', { roughness: 0.35, metalness: 0.5 });
    const lampBulbMat = new THREE.MeshStandardMaterial({ color: '#fef08a', emissive: '#facc15', emissiveIntensity: 1.5 });
    for (let sx = -16; sx <= maxX - 2; sx += 12) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.2, 8), lampPoleMat);
      pole.position.set(sx, 1.1, 11.2);
      pole.castShadow = true;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), lampBulbMat);
      bulb.position.set(sx, 2.25, 11.2);
      warehouseShellGroup.add(pole, bulb);
      // Cute dual-sphere bush beside each lamp
      const bush = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), getMat('#16a34a', { roughness: 0.6 }));
      bush.position.set(sx + 1.4, 0.34, 11.35);
      bush.castShadow = true;
      warehouseShellGroup.add(bush);
    }
  }

  // Tier 3+: Glowing cyan/gold floor baseboard LEDs + illuminated "CARGO EMPIRE HQ" marquee sign!
  if (designTier >= 3) {
    const baseLedColor = designTier >= 4 ? '#facc15' : '#22d3ee';
    const baseLedMat = new THREE.MeshStandardMaterial({ color: baseLedColor, emissive: baseLedColor, emissiveIntensity: 1.25 });
    const backLed = new THREE.Mesh(new THREE.BoxGeometry(w - 0.6, 0.08, 0.06), baseLedMat);
    backLed.position.set(cx, 0.12, minZ + 0.22);
    const westLed = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, d - 0.6), baseLedMat);
    westLed.position.set(minX + 0.22, 0.12, cz);
    const eastLed = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, d - 0.6), baseLedMat);
    eastLed.position.set(maxX - 0.22, 0.12, cz);
    warehouseShellGroup.add(backLed, westLed, eastLed);

    const marqueeTitle = designTier >= 4 ? '★ CARGO EMPIRE HQ ★' : 'CARGO EMPIRE HUB';
    const marqueeBg = designTier >= 4 ? '#1e1b4b' : '#0f172a';
    const marqueeAcc = designTier >= 4 ? '#facc15' : '#38bdf8';
    const marquee = new THREE.Mesh(
      new THREE.BoxGeometry(7.8, 1.35, 0.28),
      getMat(designTier >= 4 ? '#ca8a04' : '#334155', { roughness: 0.25, metalness: 0.45 })
    );
    marquee.position.set(cx, 3.65, minZ - 0.05);
    const mFace = new THREE.Mesh(
      new THREE.PlaneGeometry(7.4, 1.1),
      new THREE.MeshBasicMaterial({ map: createMarqueeSignTexture(marqueeTitle, marqueeBg, marqueeAcc) })
    );
    mFace.position.set(cx, 3.65, minZ + 0.11);
    warehouseShellGroup.add(marquee, mFace);
  }

  // Tier 4: Luxury Golden Trophy Pedestal in back-east showcase alcove (clear of Forklift Bay 2 & Dock 5 belt!)
  if (designTier >= 4 && state.eastExpanded && state.northExpanded) {
    const tGroup = new THREE.Group();
    const pedBase = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.72, 1.1), getMat('#1e293b', { roughness: 0.3, metalness: 0.4 }));
    pedBase.position.y = 0.36;
    pedBase.castShadow = true;
    const pedTrim = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.1, 1.2), tierTrimMat);
    pedTrim.position.y = 0.74;
    const cupStem = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.24, 0.42, 12), tierTrimMat);
    cupStem.position.y = 1.0;
    const cupBowl = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.2, 0.52, 14), tierTrimMat);
    cupBowl.position.y = 1.44;
    cupBowl.castShadow = true;
    const starGlow = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.22, 0),
      new THREE.MeshStandardMaterial({ color: '#fef08a', emissive: '#facc15', emissiveIntensity: 1.5, roughness: 0.15, metalness: 0.6 })
    );
    starGlow.position.y = 1.98;
    tGroup.add(pedBase, pedTrim, cupStem, cupBowl, starGlow);
    tGroup.position.set(maxX - 1.3, 0, -10.8);
    warehouseShellGroup.add(tGroup);
  }

  // Stylish Customer ENTRANCE & EXIT Portals (modern awning canopy, framed glass jambs, LED strip & threshold mat)
  const addCustomerPortal = (px, title, accentHex, glowHex) => {
    const frameMat = getMat('#1e293b', { roughness: 0.35, metalness: 0.35 });
    const accentMat = getMat(accentHex, { roughness: 0.3 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#bae6fd',
      roughness: 0.12,
      metalness: 0.1,
      transparent: true,
      opacity: 0.34,
    });
    const ledMat = new THREE.MeshStandardMaterial({
      color: glowHex,
      emissive: glowHex,
      emissiveIntensity: 1.1,
    });

    // Header beam & top trim
    const beam = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.54, 0.48), wallWhiteMat);
    beam.position.set(px, 2.06, maxZ);
    beam.castShadow = true;
    const trim = new THREE.Mesh(new THREE.BoxGeometry(3.46, 0.16, 0.52), tierTrimMat);
    trim.position.set(px, 2.4, maxZ);

    // Protruding modern canopy/awning with under-glow LED strip
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.12, 0.95), frameMat);
    canopy.position.set(px, 2.34, maxZ + 0.46);
    canopy.castShadow = true;
    const canopyLip = new THREE.Mesh(new THREE.BoxGeometry(3.64, 0.06, 0.08), accentMat);
    canopyLip.position.set(px, 2.34, maxZ + 0.94);
    const canopyLed = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.04, 0.06), ledMat);
    canopyLed.position.set(px, 2.26, maxZ + 0.62);

    // Side architectural pillars + frosted glass sidelights
    [-1.48, 1.48].forEach((ox) => {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.24, 2.34, 0.52), frameMat);
      jamb.position.set(px + ox, 1.17, maxZ);
      jamb.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.0, 0.54), accentMat);
      stripe.position.set(px + ox * 0.92, 1.05, maxZ);
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.85, 0.06), glassMat);
      glass.position.set(px + ox * 0.8, 1.0, maxZ);
      warehouseShellGroup.add(jamb, stripe, glass);
    });

    // Overhead illuminated sign
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 0.42),
      new THREE.MeshBasicMaterial({ map: createDockSignTexture(title) })
    );
    sign.position.set(px, 2.06, maxZ + 0.25);

    // Layered threshold mat (dark outer frame + colored center runner)
    const matOuter = new THREE.Mesh(new THREE.PlaneGeometry(2.65, 1.35), getMat('#1e293b', { roughness: 0.85 }));
    matOuter.rotation.x = -Math.PI / 2;
    matOuter.position.set(px, 0.022, maxZ + 0.08);
    const matInner = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 0.98), getMat(accentHex, { roughness: 0.72 }));
    matInner.rotation.x = -Math.PI / 2;
    matInner.position.set(px, 0.026, maxZ + 0.08);

    warehouseShellGroup.add(beam, trim, canopy, canopyLip, canopyLed, sign, matOuter, matInner);
  };

  addCustomerPortal(-9.0, 'ENTRANCE', '#16a34a', '#4ade80');
  addCustomerPortal(-2.8, 'EXIT', '#ea580c', '#fb923c');

  // Dedicated Customer Waiting Lounge — Plush Red Carpet with Golden Border & Cozy VIP Decorations!
  const carpetOuter = new THREE.Mesh(
    new THREE.PlaneGeometry(8.8, 7.6),
    getMat('#991b1b', { roughness: 0.88 })
  );
  carpetOuter.rotation.x = -Math.PI / 2;
  carpetOuter.position.set(-15.4, 0.02, 0.2);
  carpetOuter.receiveShadow = true;
  warehouseShellGroup.add(carpetOuter);

  const carpetInner = new THREE.Mesh(
    new THREE.PlaneGeometry(8.1, 6.9),
    getMat('#dc2626', { roughness: 0.9 })
  );
  carpetInner.rotation.x = -Math.PI / 2;
  carpetInner.position.set(-15.4, 0.024, 0.2);
  carpetInner.receiveShadow = true;
  warehouseShellGroup.add(carpetInner);

  // Golden carpet border trim around the entire Waiting Lounge
  const carpetGoldMat = getMat('#facc15', { roughness: 0.3, metalness: 0.45 });
  const bN = new THREE.Mesh(new THREE.PlaneGeometry(8.9, 0.16), carpetGoldMat);
  bN.rotation.x = -Math.PI / 2; bN.position.set(-15.4, 0.027, -3.62);
  const bS = new THREE.Mesh(new THREE.PlaneGeometry(8.9, 0.16), carpetGoldMat);
  bS.rotation.x = -Math.PI / 2; bS.position.set(-15.4, 0.027, 4.02);
  const bE = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 7.78), carpetGoldMat);
  bE.rotation.x = -Math.PI / 2; bE.position.set(-10.98, 0.027, 0.2);
  const bW = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 7.78), carpetGoldMat);
  bW.rotation.x = -Math.PI / 2; bW.position.set(-19.82, 0.027, 0.2);
  warehouseShellGroup.add(bN, bS, bE, bW);

  // Golden VIP Stanchion Posts & Velvet Rope at lounge entrance edges (wide central opening)
  const postMat = getMat('#eab308', { roughness: 0.25, metalness: 0.6 });
  const ropeMat = getMat('#b91c1c', { roughness: 0.65 });
  [[-11.05, -3.35], [-11.05, -1.65], [-11.05, 2.05], [-11.05, 3.75]].forEach(([px, pz]) => {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.06, 12), postMat);
    base.position.set(px, 0.03, pz);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.78, 10), postMat);
    pole.position.set(px, 0.42, pz);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), postMat);
    finial.position.set(px, 0.84, pz);
    warehouseShellGroup.add(base, pole, finial);
  });
  [-2.5, 2.9].forEach((rz) => {
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.65, 8), ropeMat);
    rope.rotation.x = Math.PI / 2;
    rope.position.set(-11.05, 0.62, rz);
    warehouseShellGroup.add(rope);
  });

  // Cozy Corner Potted Plants in Waiting Lounge
  const potMat = getMat('#b45309', { roughness: 0.6 });
  const leafMat1 = getMat('#16a34a', { roughness: 0.5 });
  const leafMat2 = getMat('#22c55e', { roughness: 0.45 });
  [[-19.25, -3.15], [-19.25, 3.45]].forEach(([px, pz]) => {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.38, 10), potMat);
    pot.position.set(px, 0.19, pz);
    pot.castShadow = true;
    const bush1 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32, 0), leafMat1);
    bush1.position.set(px, 0.58, pz);
    bush1.castShadow = true;
    const bush2 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), leafMat2);
    bush2.position.set(px + 0.06, 0.82, pz - 0.04);
    warehouseShellGroup.add(pot, bush1, bush2);
  });

  // Warm Standing Floor Lamp in back-east corner of Waiting Lounge
  const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.06, 12), postMat);
  lampBase.position.set(-11.45, 0.03, -3.15);
  const lampPole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.55, 10), postMat);
  lampPole.position.set(-11.45, 0.8, -3.15);
  const lampShade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.3, 0.34, 12),
    new THREE.MeshStandardMaterial({ color: '#fef08a', emissive: '#facc15', emissiveIntensity: 0.95, roughness: 0.3 })
  );
  lampShade.position.set(-11.45, 1.62, -3.15);
  warehouseShellGroup.add(lampBase, lampPole, lampShade);

  // Cute Low Coffee Table with Colorful Magazines in lounge center-north
  const tblTop = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.08, 0.65), getMat('#78350f', { roughness: 0.45 }));
  tblTop.position.set(-15.1, 0.36, -1.1);
  tblTop.castShadow = true;
  const mag1 = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.2), getMat('#38bdf8', { roughness: 0.4 }));
  mag1.position.set(-15.32, 0.415, -1.06);
  mag1.rotation.y = 0.22;
  const mag2 = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.19), getMat('#facc15', { roughness: 0.4 }));
  mag2.position.set(-14.88, 0.415, -1.14);
  mag2.rotation.y = -0.3;
  [[-0.48, -0.24], [0.48, -0.24], [-0.48, 0.24], [0.48, 0.24]].forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.34, 0.07), getMat('#451a03', { roughness: 0.5 }));
    leg.position.set(-15.1 + lx, 0.17, -1.1 + lz);
    warehouseShellGroup.add(leg);
  });
  warehouseShellGroup.add(tblTop, mag1, mag2);

  const waitSign = new THREE.Mesh(
    new THREE.PlaneGeometry(2.8, 0.52),
    new THREE.MeshBasicMaterial({ map: createDockSignTexture('WAITING AREA') })
  );
  waitSign.rotation.x = -Math.PI / 2;
  waitSign.position.set(-15.4, 0.03, 3.65);
  warehouseShellGroup.add(waitSign);

  // Waiting Lounge benches aligned 1-to-1 with 15 WAIT_SEATS (West bench hidden once plush Sofa is placed!)
  const hasSofa = skinStateReady && skinState.decor.includes('sofa');
  const benchMat = getMat('#f59e0b', { roughness: 0.5 });
  if (!hasSofa) {
    const row1 = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.34, 2.45), benchMat);
    row1.position.set(-19.25, 0.17, 1.0);
    row1.castShadow = true;
    row1.receiveShadow = true;
    warehouseShellGroup.add(row1);
  }
  if (state.waitingCapacity > 3) {
    const row2 = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.34, 2.45), benchMat);
    row2.position.set(-16.5, 0.17, 1.0);
    row2.castShadow = true;
    row2.receiveShadow = true;
    warehouseShellGroup.add(row2);
  }
  if (state.waitingCapacity > 6) {
    const row3 = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.34, 2.45), benchMat);
    row3.position.set(-13.7, 0.17, 1.0);
    row3.castShadow = true;
    row3.receiveShadow = true;
    warehouseShellGroup.add(row3);
  }
  if (state.waitingCapacity > 9) {
    const row4 = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.34, 0.62), benchMat);
    row4.position.set(-15.1, 0.17, -2.55);
    row4.castShadow = true;
    row4.receiveShadow = true;
    warehouseShellGroup.add(row4);
  }
  if (state.waitingCapacity > 12) {
    const row5 = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.34, 0.62), benchMat);
    row5.position.set(-15.1, 0.17, 3.05);
    row5.castShadow = true;
    row5.receiveShadow = true;
    warehouseShellGroup.add(row5);
  }

  // Dedicated ENTRANCE & EXIT doorways replace the old decorative service door on the front wall

  // Back wall interior structural pillars (skip near wall art, TV, and Forklift Bay 1)
  const pillarMat = getMat('#94a3b8', { roughness: 0.45 });
  const skipPillarXs = [-3.4, -0.6, 1.9, ...(state.northExpanded ? [-8.0] : [])];
  for (let px = minX + 3.2; px < maxX - 1.5; px += 4.8) {
    if (skipPillarXs.some((sx) => Math.abs(px - sx) < 1.4)) continue;
    const pil = new THREE.Mesh(new THREE.BoxGeometry(0.45, 2.65, 0.45), pillarMat);
    pil.position.set(px, 1.32, minZ + 0.2);
    pil.castShadow = true;
    warehouseShellGroup.add(pil);
  }

  // Dock bays (3 in starter, 5 after East Expansion) with tall framed portals & overhead Dock signs
  const dockXs = state.eastExpanded ? [2, 6, 10, 14, 18] : [2, 6, 10];
  const bayLines = state.eastExpanded ? [0.3, 3.8, 7.8, 11.8, 15.8, 19.8] : [0.3, 3.8, 7.8, 11.8];
  bayLines.forEach((bx) => {
    const line = new THREE.Mesh(bayLineGeo, dashMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(bx, 0.025, 5.1);
    warehouseShellGroup.add(line);
  });

  // Continuous raised header beam above all docks + taller pillars between docks (full truck/cargo clearance!)
  const dockWallStart = 0.0;
  const dockWallEnd = maxX + 0.1;
  const dockWallLen = dockWallEnd - dockWallStart;
  const headerBeam = new THREE.Mesh(new THREE.BoxGeometry(dockWallLen, 0.52, 0.45), wallWhiteMat);
  headerBeam.position.set((dockWallStart + dockWallEnd) / 2, 2.48, maxZ);
  headerBeam.castShadow = true;
  warehouseShellGroup.add(headerBeam);
  const headerTopTrim = new THREE.Mesh(new THREE.BoxGeometry(dockWallLen + 0.04, 0.2, 0.49), tierTrimMat);
  headerTopTrim.position.set((dockWallStart + dockWallEnd) / 2, 2.82, maxZ);
  warehouseShellGroup.add(headerTopTrim);

  // Sleek continuous rain canopy over all cargo dock bays
  const dockFrameMat = getMat('#1e293b', { roughness: 0.35, metalness: 0.35 });
  const dockCanopy = new THREE.Mesh(new THREE.BoxGeometry(dockWallLen + 0.2, 0.12, 0.85), dockFrameMat);
  dockCanopy.position.set((dockWallStart + dockWallEnd) / 2, 2.74, maxZ + 0.42);
  dockCanopy.castShadow = true;
  warehouseShellGroup.add(dockCanopy);
  const dockCanopyLip = new THREE.Mesh(new THREE.BoxGeometry(dockWallLen + 0.24, 0.06, 0.08), tierTrimMat);
  dockCanopyLip.position.set((dockWallStart + dockWallEnd) / 2, 2.74, maxZ + 0.85);
  warehouseShellGroup.add(dockCanopyLip);

  const sepXs = state.eastExpanded ? [0.2, 4.0, 8.0, 12.0, 16.0, 20.0] : [0.2, 4.0, 8.0, 11.9];
  sepXs.forEach((sx) => {
    const sep = new THREE.Mesh(new THREE.BoxGeometry(0.55, 2.26, 0.45), wallWhiteMat);
    sep.position.set(sx, 1.13, maxZ);
    sep.castShadow = true;
    warehouseShellGroup.add(sep);
    // Dark rubber dock bumper on lower pillar face
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.55, 0.12), dockFrameMat);
    bumper.position.set(sx, 0.45, maxZ + 0.26);
    warehouseShellGroup.add(bumper);
  });

  const shutterMat = getMat('#cbd5e1', { roughness: 0.32, metalness: 0.45 });
  const dockLampMat = new THREE.MeshStandardMaterial({
    color: '#4ade80',
    emissive: '#22c55e',
    emissiveIntensity: 1.2,
  });
  dockXs.forEach((dx, idx) => {
    [-1.45, 1.45].forEach((ox) => {
      const b = new THREE.Mesh(bollardGeo, bollardMat);
      b.position.set(dx + ox, 0.36, maxZ + 0.35);
      b.castShadow = true;
      warehouseShellGroup.add(b);
      // Sleek dark metallic side jamb inside each cargo portal
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.22, 0.5), dockFrameMat);
      jamb.position.set(dx + (ox > 0 ? 1.52 : -1.52), 1.11, maxZ);
      warehouseShellGroup.add(jamb);
    });
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(3.18, 0.16, 0.52), dockFrameMat);
    lintel.position.set(dx, 2.22, maxZ);
    warehouseShellGroup.add(lintel);

    // Partially rolled-up metallic shutter slats at top of cargo bay
    for (let s = 0; s < 3; s++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.08, 0.08), shutterMat);
      slat.position.set(dx, 2.08 - s * 0.1, maxZ);
      warehouseShellGroup.add(slat);
    }

    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 0.4),
      new THREE.MeshBasicMaterial({ map: createDockSignTexture(`Dock ${idx + 1}`) })
    );
    sign.position.set(dx, 2.48, maxZ + 0.24);
    warehouseShellGroup.add(sign);

    // Status indicator lamp next to dock sign
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), dockLampMat);
    lamp.position.set(dx + 0.94, 2.48, maxZ + 0.25);
    warehouseShellGroup.add(lamp);

    if (designTier >= 3) {
      const dockLed = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.08, 0.07),
        new THREE.MeshStandardMaterial({
          color: designTier >= 4 ? '#facc15' : '#4ade80',
          emissive: designTier >= 4 ? '#eab308' : '#22c55e',
          emissiveIntensity: 1.25,
        })
      );
      dockLed.position.set(dx, 2.26, maxZ + 0.27);
      warehouseShellGroup.add(dockLed);
    }
  });

  // Clean rack-free interior walls — only a tiny neat pallet stack in the back-east corner (hidden when Forklift occupies it)
  if (!(state.eastExpanded && state.northExpanded)) {
    addPalletStackTo(warehouseShellGroup, maxX - 1.4, minZ + 2.2);
  }

  // Max-level / North-Expanded Cargo Storage Racks & Boxes behind the Cash Desk (fills the back-west wing!)
  if (state.northExpanded || designTier >= 4) {
    const rackPostMat = getMat('#1e293b', { roughness: 0.38, metalness: 0.45 });
    const rackBeamMat = getMat('#f97316', { roughness: 0.35 });
    const rackShelfMat = getMat('#cbd5e1', { roughness: 0.5 });
    const boxCols = ['#d97706', '#b45309', '#f59e0b', '#38bdf8', '#22c55e'];

    const addCargoRack = (rx, rz) => {
      const rGrp = new THREE.Group();
      // 4 upright steel posts
      [[-1.35, -0.45], [1.35, -0.45], [-1.35, 0.45], [1.35, 0.45]].forEach(([px, pz]) => {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, 2.35, 0.11), rackPostMat);
        post.position.set(px, 1.18, pz);
        post.castShadow = true;
        rGrp.add(post);
      });
      // 3 shelf levels with orange front/back beams and stacked cargo boxes
      [0.42, 1.2, 1.98].forEach((sy, lvl) => {
        const shelf = new THREE.Mesh(new THREE.BoxGeometry(2.72, 0.07, 0.92), rackShelfMat);
        shelf.position.y = sy;
        shelf.receiveShadow = true;
        const beamF = new THREE.Mesh(new THREE.BoxGeometry(2.76, 0.1, 0.06), rackBeamMat);
        beamF.position.set(0, sy, 0.47);
        const beamB = new THREE.Mesh(new THREE.BoxGeometry(2.76, 0.1, 0.06), rackBeamMat);
        beamB.position.set(0, sy, -0.47);
        rGrp.add(shelf, beamF, beamB);

        // 4 cargo boxes neatly arranged on each shelf
        for (let b = 0; b < 4; b++) {
          const bw = 0.48 + ((b + lvl) % 2) * 0.08;
          const bh = 0.38 + ((b * 2 + lvl) % 2) * 0.12;
          const box = new THREE.Mesh(
            new THREE.BoxGeometry(bw, bh, 0.56),
            getMat(boxCols[(b + lvl * 2) % boxCols.length], { roughness: 0.55 })
          );
          box.position.set(-0.96 + b * 0.64, sy + 0.04 + bh / 2, ((b + lvl) % 2 - 0.5) * 0.12);
          box.castShadow = true;
          rGrp.add(box);
        }
      });
      rGrp.position.set(rx, 0, rz);
      warehouseShellGroup.add(rGrp);
    };

    const backRackZ = state.northExpanded ? -15.4 : -8.9;
    addCargoRack(-17.0, backRackZ);
    addCargoRack(-13.0, backRackZ);
    if (state.northExpanded) {
      addCargoRack(-16.0, -11.6);
      addPalletStackTo(warehouseShellGroup, -11.6, -11.6);
      addPalletStackTo(warehouseShellGroup, -18.4, -11.6);
    }
  }

  if (animatePop) shellPopTimer = 0.35;
  freezeStaticTree(warehouseShellGroup, false);
  if (skinStateReady && typeof rebuildShopDecor === 'function') rebuildShopDecor();
}

rebuildWarehouseShell(false);

// =====================================================================
// CHARACTERS (LEGO Minifigure Style)
// =====================================================================
const CHAR_GEO = {
  torso: new THREE.BoxGeometry(0.68, 0.72, 0.38),
  head: new THREE.CylinderGeometry(0.26, 0.26, 0.44, 16),
  headStud: new THREE.CylinderGeometry(0.12, 0.12, 0.1, 12),
  hatDome: new THREE.SphereGeometry(0.28, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
  hatBrim: new THREE.CylinderGeometry(0.32, 0.32, 0.05, 14),
  eye: new THREE.SphereGeometry(0.042, 8, 8),
  brow: new THREE.BoxGeometry(0.085, 0.022, 0.02),
  mouth: new THREE.TorusGeometry(0.062, 0.015, 6, 12, Math.PI),
  arm: new THREE.CylinderGeometry(0.11, 0.12, 0.58, 10),
  hand: new THREE.SphereGeometry(0.11, 8, 8),
  leg: new THREE.BoxGeometry(0.3, 0.56, 0.34),
};
const EYE_MAT = new THREE.MeshBasicMaterial({ color: '#0f172a' });
const SKIN_BASE_COLOR = new THREE.Color('#facc15');
const SKIN_ANGRY_COLOR = new THREE.Color('#dc2626');
const SKIN_ANGRY_EMISSIVE = new THREE.Color('#991b1b');

function setCharacterMood(char, mood = 'happy', anger = 0) {
  const parts = char?.userData?.parts;
  if (!parts) return;
  const a = THREE.MathUtils.clamp(anger, 0, 1);
  const aStep = Math.round(a * 20);
  if (char.userData._lastMood === mood && char.userData._lastAngerStep === aStep) return;
  char.userData._lastMood = mood;
  char.userData._lastAngerStep = aStep;
  if (parts.headMat) {
    parts.headMat.color.copy(SKIN_BASE_COLOR).lerp(SKIN_ANGRY_COLOR, a);
    parts.headMat.emissive.copy(SKIN_ANGRY_EMISSIVE);
    parts.headMat.emissiveIntensity = a > 0.35 ? (a - 0.35) * 0.55 : 0;
  }
  if (parts.lBrow && parts.rBrow) {
    if (mood === 'angry') {
      parts.lBrow.rotation.z = -0.38;
      parts.rBrow.rotation.z = 0.38;
      parts.lBrow.position.y = 1.635;
      parts.rBrow.position.y = 1.635;
    } else if (mood === 'neutral') {
      parts.lBrow.rotation.z = -0.1;
      parts.rBrow.rotation.z = 0.1;
      parts.lBrow.position.y = 1.645;
      parts.rBrow.position.y = 1.645;
    } else {
      parts.lBrow.rotation.z = 0.12;
      parts.rBrow.rotation.z = -0.12;
      parts.lBrow.position.y = 1.65;
      parts.rBrow.position.y = 1.65;
    }
  }
  if (parts.mouth) {
    if (mood === 'angry') {
      parts.mouth.rotation.z = 0;
      parts.mouth.scale.set(1.05, 0.85, 1);
      parts.mouth.position.y = 1.435;
    } else if (mood === 'neutral') {
      parts.mouth.rotation.z = Math.PI;
      parts.mouth.scale.set(0.95, 0.18, 1);
      parts.mouth.position.y = 1.465;
    } else {
      parts.mouth.rotation.z = Math.PI;
      parts.mouth.scale.set(1, 0.85, 1);
      parts.mouth.position.y = 1.495;
    }
  }
}

function createCharacter(shirtColor, pantsColor = '#1d4ed8', hatColor = null) {
  const group = new THREE.Group();
  const skin = getMat('#facc15', { roughness: 0.3 });
  const headMat = skin.clone();
  const shirt = getMat(shirtColor, { roughness: 0.35 });
  const pants = getMat(pantsColor, { roughness: 0.42 });

  const torso = new THREE.Mesh(CHAR_GEO.torso, shirt);
  torso.position.y = 0.92;

  const head = new THREE.Mesh(CHAR_GEO.head, headMat);
  head.position.y = 1.54;

  const stud = new THREE.Mesh(CHAR_GEO.headStud, headMat);
  stud.position.y = 1.8;

  const lEye = new THREE.Mesh(CHAR_GEO.eye, EYE_MAT);
  lEye.position.set(-0.09, 1.58, 0.24);
  const rEye = new THREE.Mesh(CHAR_GEO.eye, EYE_MAT);
  rEye.position.set(0.09, 1.58, 0.24);

  const lBrow = new THREE.Mesh(CHAR_GEO.brow, EYE_MAT);
  lBrow.position.set(-0.09, 1.65, 0.255);
  lBrow.rotation.z = 0.12;
  const rBrow = new THREE.Mesh(CHAR_GEO.brow, EYE_MAT);
  rBrow.position.set(0.09, 1.65, 0.255);
  rBrow.rotation.z = -0.12;

  const mouth = new THREE.Mesh(CHAR_GEO.mouth, EYE_MAT);
  mouth.position.set(0, 1.495, 0.252);
  mouth.rotation.z = Math.PI;
  mouth.scale.set(1, 0.85, 1);

  let dome = null;
  let brim = null;
  if (hatColor) {
    const hatMat = getMat(hatColor, { roughness: 0.3 });
    dome = new THREE.Mesh(CHAR_GEO.hatDome, hatMat);
    dome.position.y = 1.68;
    brim = new THREE.Mesh(CHAR_GEO.hatBrim, hatMat);
    brim.position.set(0, 1.7, 0.05);
    group.add(dome, brim);
  }

  const leftArm = new THREE.Group();
  leftArm.position.set(-0.46, 1.15, 0);
  const laMesh = new THREE.Mesh(CHAR_GEO.arm, shirt);
  laMesh.position.y = -0.22;
  const lhMesh = new THREE.Mesh(CHAR_GEO.hand, skin);
  lhMesh.position.y = -0.52;
  leftArm.add(laMesh, lhMesh);

  const rightArm = new THREE.Group();
  rightArm.position.set(0.46, 1.15, 0);
  const raMesh = new THREE.Mesh(CHAR_GEO.arm, shirt);
  raMesh.position.y = -0.22;
  const rhMesh = new THREE.Mesh(CHAR_GEO.hand, skin);
  rhMesh.position.y = -0.52;
  rightArm.add(raMesh, rhMesh);

  const leftLeg = new THREE.Mesh(CHAR_GEO.leg, pants);
  leftLeg.position.set(-0.17, 0.28, 0);
  const rightLeg = new THREE.Mesh(CHAR_GEO.leg, pants);
  rightLeg.position.set(0.17, 0.28, 0);

  // Only torso casts shadow (grounding is reinforced by baked AO_CHAR_MAT) -> 9x fewer character shadow draw calls!
  torso.castShadow = true;
  group.add(torso, head, stud, lEye, rEye, lBrow, rBrow, mouth, leftArm, rightArm, leftLeg, rightLeg);

  const aoShadow = new THREE.Mesh(AO_QUAD_GEO, AO_CHAR_MAT);
  aoShadow.rotation.x = -Math.PI / 2;
  aoShadow.scale.set(0.92, 0.92, 1);
  aoShadow.position.y = 0.014;
  group.add(aoShadow);

  const stackGroup = new THREE.Group();
  stackGroup.position.set(0, 0.95, 0.52);
  group.add(stackGroup);

  const costumeGroup = new THREE.Group();
  group.add(costumeGroup);

  group.userData = {
    stackGroup,
    costumeGroup,
    aoShadow,
    limbs: { leftArm, rightArm, leftLeg, rightLeg },
    parts: { torso, head, headMat, stud, lEye, rEye, lBrow, rBrow, mouth, laMesh, raMesh, lhMesh, rhMesh, leftLeg, rightLeg, dome, brim },
    baseColors: { shirtColor, pantsColor, hatColor },
  };
  scene.add(group);
  return group;
}

const CUST_HAT_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#06b6d4', '#1e293b', '#f97316'];
// Pre-allocated shared hat geometries -> ZERO GPU geometry leaks across hundreds of spawned customers!
const HAT_GEO = {
  capBrim: new THREE.BoxGeometry(0.46, 0.045, 0.28),
  beanieCuff: new THREE.CylinderGeometry(0.285, 0.285, 0.1, 12),
  beaniePom: new THREE.SphereGeometry(0.095, 8, 6),
  topBrim: new THREE.CylinderGeometry(0.38, 0.38, 0.05, 12),
  topBand: new THREE.CylinderGeometry(0.255, 0.255, 0.09, 12),
  topCrown: new THREE.CylinderGeometry(0.24, 0.24, 0.38, 12),
  sunBrim: new THREE.CylinderGeometry(0.46, 0.48, 0.045, 12),
  sunCrown: new THREE.CylinderGeometry(0.22, 0.27, 0.24, 12),
  sunRibbon: new THREE.CylinderGeometry(0.268, 0.275, 0.06, 12),
  propBrim: new THREE.BoxGeometry(0.42, 0.04, 0.22),
  propPin: new THREE.CylinderGeometry(0.025, 0.025, 0.1, 6),
  propBlade: new THREE.BoxGeometry(0.34, 0.025, 0.06),
  beretBody: new THREE.CylinderGeometry(0.31, 0.25, 0.13, 12),
  beretStem: new THREE.CylinderGeometry(0.02, 0.02, 0.09, 6),
};
function attachRandomCustomerHat(char) {
  const roll = Math.random();
  if (roll < 0.12) return;
  const col = CUST_HAT_COLORS[Math.floor(Math.random() * CUST_HAT_COLORS.length)];
  const accent = CUST_HAT_COLORS[Math.floor(Math.random() * CUST_HAT_COLORS.length)];
  const mat = getMat(col, { roughness: 0.35 });
  const accMat = getMat(accent, { roughness: 0.3 });
  const hatGrp = new THREE.Group();

  const style = Math.floor(Math.random() * 6);
  if (style === 0) {
    const dome = new THREE.Mesh(CHAR_GEO.hatDome, mat);
    dome.position.y = 1.68;
    const brim = new THREE.Mesh(HAT_GEO.capBrim, mat);
    brim.position.set(0, 1.7, 0.2);
    hatGrp.add(dome, brim);
  } else if (style === 1) {
    const dome = new THREE.Mesh(CHAR_GEO.hatDome, mat);
    dome.position.y = 1.7;
    const cuff = new THREE.Mesh(HAT_GEO.beanieCuff, accMat);
    cuff.position.y = 1.72;
    const pom = new THREE.Mesh(HAT_GEO.beaniePom, accMat);
    pom.position.y = 2.02;
    hatGrp.add(dome, cuff, pom);
  } else if (style === 2) {
    const brim = new THREE.Mesh(HAT_GEO.topBrim, mat);
    brim.position.y = 1.74;
    const band = new THREE.Mesh(HAT_GEO.topBand, accMat);
    band.position.y = 1.81;
    const crown = new THREE.Mesh(HAT_GEO.topCrown, mat);
    crown.position.y = 1.98;
    hatGrp.add(brim, band, crown);
  } else if (style === 3) {
    const brim = new THREE.Mesh(HAT_GEO.sunBrim, mat);
    brim.position.y = 1.73;
    const crown = new THREE.Mesh(HAT_GEO.sunCrown, mat);
    crown.position.y = 1.86;
    const ribbon = new THREE.Mesh(HAT_GEO.sunRibbon, accMat);
    ribbon.position.y = 1.78;
    hatGrp.add(brim, crown, ribbon);
  } else if (style === 4) {
    const dome = new THREE.Mesh(CHAR_GEO.hatDome, mat);
    dome.position.y = 1.68;
    const brim = new THREE.Mesh(HAT_GEO.propBrim, accMat);
    brim.position.set(0, 1.7, 0.18);
    const pin = new THREE.Mesh(HAT_GEO.propPin, getMat('#facc15', { roughness: 0.25 }));
    pin.position.y = 1.98;
    const blade = new THREE.Mesh(HAT_GEO.propBlade, getMat('#facc15', { roughness: 0.25 }));
    blade.position.y = 2.04;
    hatGrp.add(dome, brim, pin, blade);
  } else {
    const beret = new THREE.Mesh(HAT_GEO.beretBody, mat);
    beret.position.set(0.03, 1.79, 0);
    beret.rotation.z = -0.14;
    const stem = new THREE.Mesh(HAT_GEO.beretStem, mat);
    stem.position.set(0.06, 1.89, 0);
    hatGrp.add(beret, stem);
  }
  char.add(hatGrp);
}

function disposeCustomer(c) {
  scene.remove(c);
  try {
    if (c.userData?.parts?.headMat) c.userData.parts.headMat.dispose();
    if (c.userData?.patienceBar?.fgMat) c.userData.patienceBar.fgMat.dispose();
  } catch {}
}

let elapsed = 0;
function animateLimbs(obj, moving, speed = 5.0, dt = 0.016) {
  const l = obj.userData.limbs;
  if (!l) return;
  if (obj.userData.sitting) return;
  if (!moving) {
    l.leftLeg.rotation.x = 0;
    l.rightLeg.rotation.x = 0;
    l.leftArm.rotation.x = 0;
    l.rightArm.rotation.x = 0;
    return;
  }
  const rate = THREE.MathUtils.clamp(speed / 5.0, 0.42, 1.55);
  obj.userData.walkPhase = (obj.userData.walkPhase || 0) + dt * 14 * rate;
  const amp = 0.35 + Math.min(0.25, rate * 0.2);
  const s = Math.sin(obj.userData.walkPhase) * amp;
  l.leftLeg.rotation.x = s;
  l.rightLeg.rotation.x = -s;
  l.leftArm.rotation.x = -s * 0.7;
  l.rightArm.rotation.x = s * 0.7;
}

function setCharacterSitting(char, sitting, seatY = 0.18) {
  const l = char.userData.limbs;
  if (!l) return;
  char.userData.sitting = sitting;
  if (char.userData.aoShadow) char.userData.aoShadow.visible = !sitting;
  if (sitting) {
    char.position.y = seatY;
    l.leftLeg.rotation.x = -Math.PI / 2;
    l.rightLeg.rotation.x = -Math.PI / 2;
    l.leftLeg.position.set(-0.17, 0.36, 0.22);
    l.rightLeg.position.set(0.17, 0.36, 0.22);
    l.leftArm.rotation.x = -0.55;
    l.rightArm.rotation.x = -0.55;
  } else {
    char.position.y = 0;
    l.leftLeg.rotation.x = 0;
    l.rightLeg.rotation.x = 0;
    l.leftLeg.position.set(-0.17, 0.28, 0);
    l.rightLeg.position.set(0.17, 0.28, 0);
    l.leftArm.rotation.x = 0;
    l.rightArm.rotation.x = 0;
  }
}

function syncCharacterStack(char, items) {
  const sg = char.userData.stackGroup;
  while (sg.children.length > 0) releaseBoxMesh(sg.children[0]);
  items.forEach((type, idx) => {
    const mesh = createBoxMesh(type);
    mesh.position.y = idx * 0.36;
    sg.add(mesh);
  });
}

const player = createCharacter('#2563eb', '#1e3a8a', '#facc15');
player.position.set(0, 0, 1);

// =====================================================================
// STATIONS (Counter & Staging Table)
// =====================================================================
function createStation(x, z, w, d, color, cols, max, visible = true) {
  const group = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(w, 0.78, d), getMat('#e2e8f0', { roughness: 0.38 }));
  base.position.y = 0.39;
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  const top = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.14, d + 0.1), getMat(color, { roughness: 0.32 }));
  top.position.y = 0.85;
  top.castShadow = true;
  top.receiveShadow = true;
  group.add(top);

  const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, 0.14, d + 0.04), getMat('#475569', { roughness: 0.5 }));
  trim.position.y = 0.07;
  group.add(trim);

  // Cheap floor-contact AO skirt grounding the station cabinet onto the LEGO floor
  const aoSkirt = new THREE.Mesh(AO_QUAD_GEO, AO_RECT_MAT);
  aoSkirt.rotation.x = -Math.PI / 2;
  aoSkirt.scale.set(w + 0.52, d + 0.52, 1);
  aoSkirt.position.y = 0.013;
  group.add(aoSkirt);

  group.position.set(x, 0, z);
  group.visible = visible;
  scene.add(group);
  return { x, z, w, cols, max, mesh: group, topMesh: top, items: [], meshes: [] };
}

function syncStation(st) {
  while (st.meshes.length > 0) releaseBoxMesh(st.meshes.pop());
  const offsetX = st.boxOffsetX || 0;
  const spacing = offsetX ? 0.56 : 0.6;
  st.items.forEach((type, i) => {
    const col = i % st.cols;
    const row = Math.floor(i / st.cols);
    const m = createBoxMesh(type);
    m.position.set(st.x + offsetX - ((st.cols - 1) * spacing) / 2 + col * spacing, 1.1 + row * 0.36, st.z);
    scene.add(m);
    st.meshes.push(m);
  });
}

const dropCounter = createStation(-5, -3, 3.2, 1.8, '#2563eb', 3, 8);
dropCounter.boxOffsetX = 0.55;
const stagingTable = createStation(4.5, -3, 1.7, 1.8, '#22c55e', 3, 9, false); // top edges: x = 3.60..5.40, z = -3.95..-2.05 (0.000 flush!)

// Reception / Cashier Zone right behind the blue Drop Counter (player OR hired Clerk accepts cargo here!)
const RECEPTION_ZONE = { x: dropCounter.x, z: dropCounter.z - 1.35, radius: 2.35, matMaterial: null, sprite: null };
{
  const recMatMaterial = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#0284c7',
    emissiveIntensity: 0.45,
    roughness: 0.25,
  });
  const recMat = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.045, 1.15), recMatMaterial);
  recMat.position.set(RECEPTION_ZONE.x, 0.025, RECEPTION_ZONE.z);
  recMat.receiveShadow = true;
  scene.add(recMat);
  RECEPTION_ZONE.matMaterial = recMatMaterial;
}

// =====================================================================
// COMPACT 3D LEGO CARGO WEIGHING SCALE (Flush beside left side of Drop Counter!)
// =====================================================================
const WEIGH_SCALE = { x: -7.35, z: -2.75, busyBy: null, parcelMesh: null, displaySprite: null };
const scaleGroup = new THREE.Group();
const scaleBase = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.14, 0.78), getMat('#cbd5e1', { roughness: 0.3, metalness: 0.3 }));
scaleBase.position.y = 0.07;
scaleBase.castShadow = true;
scaleBase.receiveShadow = true;
const scalePad = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.62), getMat('#334155', { roughness: 0.55 }));
scalePad.position.y = 0.165;
const scalePole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.95, 10), getMat('#64748b', { roughness: 0.35, metalness: 0.4 }));
scalePole.position.set(0, 0.52, -0.34);
scalePole.castShadow = true;
const scaleHead = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.3, 0.14), getMat('#1e293b', { roughness: 0.35 }));
scaleHead.position.set(0, 1.02, -0.34);
scaleHead.castShadow = true;
const scaleMatZone = new THREE.Mesh(
  new THREE.BoxGeometry(0.95, 0.035, 0.72),
  new THREE.MeshStandardMaterial({ color: '#38bdf8', emissive: '#0284c7', emissiveIntensity: 0.4, roughness: 0.3 })
);
scaleMatZone.position.set(0, 0.02, 0.72);
scaleGroup.add(scaleBase, scalePad, scalePole, scaleHead, scaleMatZone);
scaleGroup.position.set(WEIGH_SCALE.x, 0, WEIGH_SCALE.z);
scene.add(scaleGroup);

function updateScaleDisplay(text, color = '#38bdf8') {
  const key = `${text}|${color}`;
  if (WEIGH_SCALE._lastDisplayKey === key) return;
  WEIGH_SCALE._lastDisplayKey = key;
  if (WEIGH_SCALE.displaySprite) {
    scene.remove(WEIGH_SCALE.displaySprite);
    WEIGH_SCALE.displaySprite.material.map.dispose();
    WEIGH_SCALE.displaySprite.material.dispose();
  }
  WEIGH_SCALE.displaySprite = createLabelSprite(text, color);
  WEIGH_SCALE.displaySprite.scale.set(1.55, 0.36, 1);
  WEIGH_SCALE.displaySprite.position.set(WEIGH_SCALE.x, 1.52, WEIGH_SCALE.z - 0.25);
  scene.add(WEIGH_SCALE.displaySprite);
}
updateScaleDisplay('⚖️ 0.0 kg', '#38bdf8');

function setScaleParcelVisual(boxType = null) {
  if (WEIGH_SCALE.parcelMesh) {
    scene.remove(WEIGH_SCALE.parcelMesh);
    WEIGH_SCALE.parcelMesh = null;
  }
  if (!boxType) return;
  const m = createBoxMesh(boxType);
  m.scale.setScalar(0.85);
  m.position.set(WEIGH_SCALE.x, 0.35, WEIGH_SCALE.z);
  scene.add(m);
  WEIGH_SCALE.parcelMesh = m;
}

// =====================================================================
// ON-COUNTER 3D CASH REGISTER (Mounted flush on Drop Counter — Clerk auto-collects!)
// =====================================================================
const CASH_DESK = { x: -6.15, z: -3.28, stackX: -6.22, stackZ: -2.62, amount: 0, meshes: [], labelSprite: null };
const cashRegisterGroup = new THREE.Group();
const regBody = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.28, 0.46), getMat('#334155', { roughness: 0.4 }));
regBody.position.set(0, 1.06, 0);
regBody.castShadow = true;
const regDrawer = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.49), getMat('#475569', { roughness: 0.45 }));
regDrawer.position.set(0, 0.965, 0.01);
const regScreen = new THREE.Mesh(
  new THREE.BoxGeometry(0.38, 0.16, 0.06),
  new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 0.95 })
);
regScreen.position.set(0, 1.28, -0.14);
const regKeys = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.22), getMat('#e2e8f0', { roughness: 0.4 }));
regKeys.position.set(0, 1.21, 0.1);
regKeys.rotation.x = 0.22;
cashRegisterGroup.add(regBody, regDrawer, regScreen, regKeys);
cashRegisterGroup.position.set(CASH_DESK.x, 0, CASH_DESK.z);
scene.add(cashRegisterGroup);

const BILL_GEO = new THREE.BoxGeometry(0.32, 0.075, 0.18);
const BILL_MAT = getMat('#22c55e', { roughness: 0.35 });
const BILL_BAND_GEO = new THREE.BoxGeometry(0.08, 0.081, 0.19);
const BILL_BAND_MAT = getMat('#fef08a', { roughness: 0.3 });

const CASH_BUNDLE_POOL = [];
function createCashBundleMesh() {
  const pooled = CASH_BUNDLE_POOL.pop();
  if (pooled) return pooled;
  const g = new THREE.Group();
  const bill = new THREE.Mesh(BILL_GEO, BILL_MAT);
  const band = new THREE.Mesh(BILL_BAND_GEO, BILL_BAND_MAT);
  g.add(bill, band);
  return g;
}
function releaseCashBundleMesh(m) {
  if (!m) return;
  if (m.parent) m.parent.remove(m);
  if (CASH_BUNDLE_POOL.length < 48) CASH_BUNDLE_POOL.push(m);
}

function syncCashDeskVisuals() {
  while (CASH_DESK.meshes.length > 0) releaseCashBundleMesh(CASH_DESK.meshes.pop());
  if (CASH_DESK.labelSprite) {
    scene.remove(CASH_DESK.labelSprite);
    CASH_DESK.labelSprite.material.map.dispose();
    CASH_DESK.labelSprite.material.dispose();
    CASH_DESK.labelSprite = null;
  }
  if (CASH_DESK.amount <= 0) return;

  // Stack up to 20 physical 3D dollar bill bundles right on the front-left of the counter!
  const bundles = Math.min(20, Math.max(1, Math.ceil(CASH_DESK.amount / 20)));
  for (let i = 0; i < bundles; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2) % 2;
    const layer = Math.floor(i / 4);
    const m = createCashBundleMesh();
    m.position.set(CASH_DESK.stackX + col * 0.36, 0.96 + layer * 0.085, CASH_DESK.stackZ + row * 0.22);
    scene.add(m);
    CASH_DESK.meshes.push(m);
  }
  CASH_DESK.labelSprite = createLabelSprite(`💵 $${Math.floor(CASH_DESK.amount)}`, '#22c55e');
  CASH_DESK.labelSprite.scale.set(1.55, 0.36, 1);
  CASH_DESK.labelSprite.position.set(CASH_DESK.x + 0.12, 2.05 + Math.min(0.45, Math.floor(bundles / 4) * 0.085), CASH_DESK.z + 0.25);
  scene.add(CASH_DESK.labelSprite);
}

const IS_SELFTEST = IS_LOCAL_HOST && new URLSearchParams(location.search).has('selftest');
function recordOperatingRevenue(amount) {
  if (amount <= 0) return;
  state.cycleRevenue += amount;
  state.totalEarned += amount;
}
function depositCashOnDesk(amount) {
  if (amount <= 0) return;
  recordOperatingRevenue(amount);
  if (state.clerkUnlocked || IS_SELFTEST || (IS_DEBUG_MODE && debugConfig.autoCollectCash)) {
    state.cash += amount;
    if (state.cash > state.peakCash) state.peakCash = state.cash;
    if (state.clerkUnlocked) clerkAnimTimer = Math.max(clerkAnimTimer, 0.35);
    return;
  }
  CASH_DESK.amount += amount;
  syncCashDeskVisuals();
}

// =====================================================================
// CONVEYOR (aligned exactly between counter's right edge and staging table's left edge)
// =====================================================================
const BELT = { startX: -3.35, endX: 3.6, z: -3.0, y: 0.69, speed: 2.2, gap: 0.55 };
const beltTex = createBeltTexture();
const beltTexSouth = createBeltTexture();
beltTexSouth.center.set(0.5, 0.5);
beltTexSouth.rotation = Math.PI / 2;
const beltTexNorth = createBeltTexture();
beltTexNorth.center.set(0.5, 0.5);
beltTexNorth.rotation = -Math.PI / 2;
const hazardTex = createHazardTexture(12);
const railMat = new THREE.MeshLambertMaterial({ map: hazardTex });
const beltSurfMats = {
  x: new THREE.MeshLambertMaterial({ map: beltTex }),
  s: new THREE.MeshLambertMaterial({ map: beltTexSouth }),
  n: new THREE.MeshLambertMaterial({ map: beltTexNorth }),
};
const BELT_LEG_GEO = new THREE.BoxGeometry(0.13, 0.38, 0.13);
const JUNCTION_LEG_GEO = new THREE.BoxGeometry(0.14, 0.36, 0.14);
const legMat = getMat('#64748b', { roughness: 0.45, metalness: 0.3 });
const junctionFrameMat = getMat('#475569', { roughness: 0.38, metalness: 0.25 });
const junctionPadMat = getMat('#27303f', { roughness: 0.55 });
const scannerMat = getMat('#cbd5e1', { roughness: 0.3, metalness: 0.25 });
const scannerDark = getMat('#334155', { roughness: 0.5 });

// CAD-exact flush conveyor segment builder (shared materials + shared leg geometry, zero unnecessary shadows!)
function addBeltSegment(parent, x1, z1, x2, z2) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.05) return;
  const cx = (x1 + x2) / 2;
  const cz = (z1 + z2) / 2;
  const horiz = Math.abs(dx) >= Math.abs(dz);
  const surfMat = horiz ? beltSurfMats.x : dz > 0 ? beltSurfMats.s : beltSurfMats.n;

  const surf = new THREE.Mesh(
    new THREE.BoxGeometry(horiz ? len : 0.96, 0.18, horiz ? 0.96 : len),
    surfMat
  );
  surf.position.set(cx, 0.42, cz);
  surf.receiveShadow = true;
  parent.add(surf);

  [-0.54, 0.54].forEach((off) => {
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(horiz ? len : 0.12, 0.24, horiz ? 0.12 : len),
      railMat
    );
    rail.position.set(horiz ? cx : cx + off, 0.45, horiz ? cz + off : cz);
    parent.add(rail);
  });

  const legCount = Math.max(1, Math.floor(len / 2.6));
  for (let i = 0; i < legCount; i++) {
    const t = (i + 0.5) / legCount;
    const lx = x1 + dx * t;
    const lz = z1 + dz * t;
    [-0.46, 0.46].forEach((off) => {
      const leg = new THREE.Mesh(BELT_LEG_GEO, legMat);
      leg.position.set(horiz ? lx : lx + off, 0.19, horiz ? lz + off : lz);
      parent.add(leg);
    });
  }
}

// Precision 1.20 x 1.20 corner/T-junction turntable hub (edges sit at exact ±0.60 from center!)
function addJunctionHub(parent, x, z) {
  const frame = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.24, 1.2), junctionFrameMat);
  frame.position.set(x, 0.44, z);
  frame.receiveShadow = true;
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.04, 0.96), junctionPadMat);
  pad.position.set(x, 0.55, z);
  parent.add(frame, pad);
  [[-0.48, -0.48], [0.48, -0.48], [-0.48, 0.48], [0.48, 0.48]].forEach(([ox, oz]) => {
    const leg = new THREE.Mesh(JUNCTION_LEG_GEO, legMat);
    leg.position.set(x + ox, 0.18, z + oz);
    parent.add(leg);
  });
}

// Main Conveyor 1: exact 0.000-unit flush fit split cleanly around the (2.0, -3.0) Dock 1 T-Junction!
const beltMesh = new THREE.Group();
addBeltSegment(beltMesh, -3.35, 0, 1.4, 0);
addJunctionHub(beltMesh, 2.0, 0);
addBeltSegment(beltMesh, 2.6, 0, 3.6, 0);

// Sleek grey-silver scanner arch at exact center (x = -0.35, z = 0) with glowing status pad on top
[-0.64, 0.64].forEach((sz) => {
  const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.35, 0.22), scannerMat);
  pillar.position.set(-0.35, 0.68, sz);
  pillar.castShadow = true;
  beltMesh.add(pillar);
});
const archTop = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.26, 1.5), scannerMat);
archTop.position.set(-0.35, 1.38, 0);
archTop.castShadow = true;
beltMesh.add(archTop);

const archGlow = new THREE.Mesh(
  new THREE.BoxGeometry(0.55, 0.08, 0.55),
  new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 1.4, roughness: 0.2 })
);
archGlow.position.set(-0.35, 1.53, 0);
beltMesh.add(archGlow);

const archTrim = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.12, 1.25), scannerDark);
archTrim.position.set(-0.35, 1.18, 0);
beltMesh.add(archTrim);

beltMesh.position.set(0, 0, BELT.z);
beltMesh.visible = false;
freezeStaticTree(beltMesh, true);
scene.add(beltMesh);
const conveyorBoxes = [];
let conveyorSpawnTimer = 0;

const CONVEYOR_MAX_LV = 5;
const CONVEYOR_UPGRADE_COSTS = [0, 380, 840, 1850, 4000];
const CONVEYOR_GLOW_COLORS = ['#22c55e', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#facc15'];
const DESK_MAX_LV = 5;
const DESK_UPGRADE_COSTS = [0, 90, 240, 580, 1350];

function getBeltSpeedMult() {
  const lv = Math.max(1, state.conveyorLevel);
  const boost = state.speedMultiplier > 1 ? 1.35 : 1.0;
  return (1 + (lv - 1) * 0.35) * boost; // 1.0x -> 1.35x -> 1.7x -> 2.05x -> 2.4x (+35% during 2x Ad Boost)
}

function getBeltGap() {
  const lv = Math.max(1, state.conveyorLevel);
  return Math.max(0.28, BELT.gap - (lv - 1) * 0.065); // packs more boxes onto belts per level!
}

function applyConveyorLevelStats() {
  const beltLv = Math.max(1, state.conveyorLevel);
  const deskLv = Math.max(1, state.deskLevel);
  const beltBonus = state.conveyorUnlocked ? (beltLv - 1) * 3 : 0;
  const deskBonus = (deskLv - 1) * 4;
  dropCounter.max = 8 + deskBonus + (state.conveyorUnlocked ? (beltLv - 1) * 2 : 0);
  stagingTable.max = 9 + beltBonus + (deskLv - 1) * 2;
  if (typeof dockOutputs !== 'undefined') {
    dockOutputs.forEach((st) => (st.max = 9 + beltBonus + (deskLv - 1) * 2));
  }
  const col = CONVEYOR_GLOW_COLORS[beltLv] || '#facc15';
  archGlow.material.color.set(col);
  archGlow.material.emissive.set(col);
  // Visually upgrade dropCounter top finish as DESK upgrades Lv.1 -> Lv.5!
  const deskColors = ['#2563eb', '#0284c7', '#06b6d4', '#7c3aed', '#eab308'];
  if (dropCounter.topMesh) {
    dropCounter.topMesh.material = getMat(deskColors[deskLv - 1] || '#eab308', {
      roughness: deskLv >= 5 ? 0.2 : 0.32,
      metalness: deskLv >= 5 ? 0.55 : deskLv >= 4 ? 0.2 : 0.05,
    });
  }
}

function updateConveyor(dt) {
  if (!state.conveyorUnlocked) return;
  const spdMult = getBeltSpeedMult();
  const gap = getBeltGap();
  beltTex.offset.x -= dt * 1.6 * spdMult;
  beltTexSouth.offset.x -= dt * 1.6 * spdMult;
  beltTexNorth.offset.x -= dt * 1.6 * spdMult;

  conveyorSpawnTimer += dt;
  const startClear = conveyorBoxes.every((b) => b.mesh.position.x > BELT.startX + gap);
  const baseDelay = state.eastExpanded ? 0.35 : 0.58;
  const spawnDelay = Math.max(0.14, baseDelay / spdMult);
  if (conveyorSpawnTimer >= spawnDelay && startClear && dropCounter.items.length > 0) {
    conveyorSpawnTimer = 0;
    const type = dropCounter.items.pop();
    syncStation(dropCounter);
    const mesh = createBoxMesh(type);
    mesh.position.set(BELT.startX, BELT.y, BELT.z);
    scene.add(mesh);
    conveyorBoxes.push({ mesh, type });
  }

  // Move boxes front-to-back; boxes queue up instead of overlapping or vanishing
  conveyorBoxes.sort((a, b) => b.mesh.position.x - a.mesh.position.x);
  const beltSpd = (state.eastExpanded ? 3.2 : BELT.speed) * spdMult;
  let limit = BELT.endX;
  for (let i = 0; i < conveyorBoxes.length; i++) {
    const b = conveyorBoxes[i];
    const prevX = b.mesh.position.x;
    b.mesh.position.x = Math.min(b.mesh.position.x + beltSpd * dt, limit);
    limit = b.mesh.position.x - gap;
    // Physically divert boxes right at the (2.0, -3.0) T-Junction into Dock 1 Branch (zero teleporting!)
    if (
      dockBranchesReady &&
      dockBranches[0].active &&
      !b.checkedDivert &&
      prevX < 2.0 &&
      b.mesh.position.x >= 2.0
    ) {
      b.checkedDivert = true;
      const br0 = dockBranches[0];
      const needDock1 = br0.output.items.length < br0.output.max && br0.boxes.every((bx) => bx.dist > 0.65);
      if (needDock1 && (couriers.length === 1 || Math.random() < 0.28)) {
        b.mesh.position.set(2.0, 0.69, -3.0);
        br0.boxes.push({ mesh: b.mesh, type: b.type, dist: 0, scanned: false });
        conveyorBoxes.splice(i, 1);
        i--;
      }
    }
  }

  const front = conveyorBoxes[0];
  if (front && front.mesh.position.x >= BELT.endX - 0.001 && stagingTable.items.length < stagingTable.max) {
    releaseBoxMesh(front.mesh);
    conveyorBoxes.shift();
    stagingTable.items.push(front.type);
    syncStation(stagingTable);
  }
}

// =====================================================================
// COURIER FLEET
// =====================================================================
const couriers = [];

const WHEEL_GEO = new THREE.CylinderGeometry(0.24, 0.24, 0.16, 14);
const HUB_GEO = new THREE.CylinderGeometry(0.11, 0.11, 0.18, 10);
const TIRE_MAT = getMat('#1e293b', { roughness: 0.75 });
const HUB_MAT = getMat('#cbd5e1', { roughness: 0.3, metalness: 0.35 });
const GLASS_MAT = getMat('#7dd3fc', { roughness: 0.12, metalness: 0.25 });
const HEADLIGHT_MAT = new THREE.MeshStandardMaterial({ color: '#fef08a', emissive: '#facc15', emissiveIntensity: 0.7 });

function addWheel(g, x, y, z, scale = 1) {
  const wg = new THREE.Group();
  const tire = new THREE.Mesh(WHEEL_GEO, TIRE_MAT);
  tire.rotation.z = Math.PI / 2;
  const hub = new THREE.Mesh(HUB_GEO, HUB_MAT);
  hub.rotation.z = Math.PI / 2;
  wg.add(tire, hub);
  wg.position.set(x, y, z);
  wg.scale.setScalar(scale);
  g.add(wg);
}

const VEHICLE_SHORT_NAMES = ['SCOOTER', 'MOTO', 'VAN', 'TRUCK'];
let vModMats = null;
function getVehicleModMats() {
  if (!vModMats) {
    vModMats = {
      leafGlow: new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 1.5 }),
      redLight: new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ef4444', emissiveIntensity: 1.8 }),
      blueLight: new THREE.MeshStandardMaterial({ color: '#38bdf8', emissive: '#0ea5e9', emissiveIntensity: 1.8 }),
      cyanNeon: new THREE.MeshStandardMaterial({ color: '#22d3ee', emissive: '#06b6d4', emissiveIntensity: 1.6 }),
      plasma: new THREE.MeshStandardMaterial({ color: '#67e8f9', emissive: '#06b6d4', emissiveIntensity: 2.0 }),
    };
  }
  return vModMats;
}

function createVehicleMesh(tier) {
  tier = Math.max(0, Math.min(VEHICLE_TIERS.length - 1, tier));
  const t = VEHICLE_TIERS[tier];
  const g = new THREE.Group();
  const vSkin = typeof getActiveVehicleSkin === 'function' ? getActiveVehicleSkin() : null;
  const primaryColor = vSkin && vSkin.body ? vSkin.body : t.color;
  const secondaryColor = vSkin && vSkin.accent ? vSkin.accent : '#9333ea';
  const bodyMat = getMat(primaryColor, {
    roughness: vSkin?.roughness ?? 0.28,
    metalness: vSkin?.metalness ?? 0.08,
  });
  const bedWallMat = getMat(secondaryColor, {
    roughness: vSkin?.roughness ?? 0.3,
    metalness: vSkin?.metalness ?? 0.08,
  });
  const glassMat = vSkin?.glass ? getMat(vSkin.glass, { roughness: 0.12, metalness: 0.3 }) : GLASS_MAT;
  const darkMat = getMat('#334155', { roughness: 0.5 });
  const skinMat = getMat('#facc15', { roughness: 0.3 });

  const cargoGroup = new THREE.Group();

  if (tier === 0) {
    // Tier 0: Cute Red Delivery Scooter
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 1.35), bodyMat);
    chassis.position.set(0, 0.42, 0);
    chassis.castShadow = true;
    const shield = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.55, 0.24), bodyMat);
    shield.position.set(0, 0.72, 0.52);
    shield.castShadow = true;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.52), darkMat);
    seat.position.set(0, 0.68, 0.02);
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.08), HEADLIGHT_MAT);
    hl.position.set(0, 0.85, 0.65);
    addWheel(g, 0, 0.24, 0.48, 0.9);
    addWheel(g, 0, 0.24, -0.48, 0.9);

    const riderBody = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.3), getMat('#f59e0b', { roughness: 0.35 }));
    riderBody.position.set(0, 0.96, 0.06);
    riderBody.castShadow = true;
    const riderHead = new THREE.Mesh(CHAR_GEO.head, skinMat);
    riderHead.scale.setScalar(0.8);
    riderHead.position.set(0, 1.32, 0.08);
    const helmet = new THREE.Mesh(CHAR_GEO.hatDome, bodyMat);
    helmet.scale.setScalar(0.95);
    helmet.position.set(0, 1.38, 0.08);
    g.add(chassis, shield, seat, hl, riderBody, riderHead, helmet);
    cargoGroup.position.set(0, 0.8, -0.48);
  } else if (tier === 1) {
    // Tier 1: Sporty Express Motorcycle / Trike (with full rider torso & rear rack!)
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.46, 1.65), bodyMat);
    chassis.position.set(0, 0.45, 0);
    chassis.castShadow = true;
    const fairing = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.58, 0.42), bodyMat);
    fairing.position.set(0, 0.78, 0.58);
    fairing.castShadow = true;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.14, 0.54), darkMat);
    seat.position.set(0, 0.72, 0.08);
    const rack = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.1, 0.68), darkMat);
    rack.position.set(0, 0.73, -0.48);
    const wind = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.32, 0.08), glassMat);
    wind.position.set(0, 1.12, 0.65);
    wind.rotation.x = -0.3;
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.08), HEADLIGHT_MAT);
    hl.position.set(0, 0.82, 0.8);
    addWheel(g, 0, 0.26, 0.6, 1.0);
    addWheel(g, -0.46, 0.26, -0.52, 1.0);
    addWheel(g, 0.46, 0.26, -0.52, 1.0);

    const riderBody = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.48, 0.3), getMat('#0ea5e9', { roughness: 0.35 }));
    riderBody.position.set(0, 0.94, 0.1);
    riderBody.castShadow = true;
    const riderHead = new THREE.Mesh(CHAR_GEO.head, skinMat);
    riderHead.scale.setScalar(0.85);
    riderHead.position.set(0, 1.32, 0.12);
    const helmet = new THREE.Mesh(CHAR_GEO.hatDome, getMat('#1e293b'));
    helmet.scale.setScalar(1.0);
    helmet.position.set(0, 1.39, 0.12);
    g.add(chassis, fairing, seat, rack, wind, hl, riderBody, riderHead, helmet);
    cargoGroup.position.set(0, 0.92, -0.48);
  } else if (tier === 2) {
    // Tier 2: Compact Delivery Van with OPEN Cargo Bed (boxes sit neatly INSIDE!)
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.46, 1.08, 0.92), bodyMat);
    cab.position.set(0, 0.8, 0.84);
    cab.castShadow = true;
    cab.receiveShadow = true;
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.42, 0.1), glassMat);
    windshield.position.set(0, 1.04, 1.28);
    windshield.rotation.x = -0.18;
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.18, 0.16), darkMat);
    bumper.position.set(0, 0.32, 1.32);
    [-0.48, 0.48].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.08), HEADLIGHT_MAT);
      hl.position.set(hx, 0.56, 1.32);
      g.add(hl);
    });
    const bedFloor = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.18, 1.48), darkMat);
    bedFloor.position.set(0, 0.44, -0.34);
    bedFloor.castShadow = true;
    bedFloor.receiveShadow = true;
    const sideWallGeo = new THREE.BoxGeometry(0.11, 0.48, 1.48);
    const leftWall = new THREE.Mesh(sideWallGeo, bodyMat);
    leftWall.position.set(-0.665, 0.68, -0.34);
    leftWall.castShadow = true;
    const rightWall = new THREE.Mesh(sideWallGeo, bodyMat);
    rightWall.position.set(0.665, 0.68, -0.34);
    rightWall.castShadow = true;
    const tailgate = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.46, 0.11), bodyMat);
    tailgate.position.set(0, 0.67, -1.03);
    tailgate.castShadow = true;
    [[-0.74, 0.78], [0.74, 0.78], [-0.74, -0.64], [0.74, -0.64]].forEach(([wx, wz]) => addWheel(g, wx, 0.25, wz, 1.05));
    g.add(cab, windshield, bumper, bedFloor, leftWall, rightWall, tailgate);
    cargoGroup.position.set(0, 0.68, -0.34);
  } else {
    // Tier 3: Compact Heavy Cargo Truck with OPEN Stake-Side Bed (boxes sit neatly INSIDE!)
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.24, 0.92), bodyMat);
    cab.position.set(0, 0.88, 0.92);
    cab.castShadow = true;
    cab.receiveShadow = true;
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.46, 0.1), glassMat);
    windshield.position.set(0, 1.12, 1.37);
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.32, 0.08), darkMat);
    grille.position.set(0, 0.56, 1.39);
    [-0.56, 0.56].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.08), HEADLIGHT_MAT);
      hl.position.set(hx, 0.52, 1.39);
      g.add(hl);
    });
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.2, 2.66), darkMat);
    chassis.position.set(0, 0.3, -0.02);
    const bedFloor = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.22, 1.82), bedWallMat);
    bedFloor.position.set(0, 0.48, -0.46);
    bedFloor.castShadow = true;
    bedFloor.receiveShadow = true;
    const sideGeo = new THREE.BoxGeometry(0.12, 0.56, 1.82);
    const leftSide = new THREE.Mesh(sideGeo, bedWallMat);
    leftSide.position.set(-0.78, 0.76, -0.46);
    leftSide.castShadow = true;
    const rightSide = new THREE.Mesh(sideGeo, bedWallMat);
    rightSide.position.set(0.78, 0.76, -0.46);
    rightSide.castShadow = true;
    const backGate = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.52, 0.12), bedWallMat);
    backGate.position.set(0, 0.74, -1.31);
    backGate.castShadow = true;
    [[-0.84, 0.88], [0.84, 0.88], [-0.84, -0.4], [0.84, -0.4], [-0.84, -1.04], [0.84, -1.04]].forEach(([wx, wz]) =>
      addWheel(g, wx, 0.27, wz, 1.12)
    );
    g.add(cab, windshield, grille, chassis, bedFloor, leftSide, rightSide, backGate);
    cargoGroup.position.set(0, 0.74, -0.46);
  }

  // Cheap underbody contact AO shadow grounding every vehicle onto floor & asphalt road
  const vehAOSizes = [
    [0.95, 1.65],
    [1.3, 1.98],
    [1.95, 2.55],
    [2.15, 3.1],
  ];
  const [aoW, aoL] = vehAOSizes[tier] || vehAOSizes[0];
  const vehAO = new THREE.Mesh(AO_QUAD_GEO, AO_VEH_MAT);
  vehAO.rotation.x = -Math.PI / 2;
  vehAO.scale.set(aoW, aoL, 1);
  vehAO.position.set(0, 0.028, 0);
  g.add(vehAO);

  // Apply physical 3D Vehicle Skin Mods (cleanly aligned with cab roof, tailgate & skirts!)
  if (vSkin && vSkin.mod && vSkin.mod !== 'none') {
    const modMats = getVehicleModMats();
    const modGrp = new THREE.Group();
    const isLarge = tier >= 2;
    const widthScale = tier === 0 ? 0.58 : tier === 1 ? 0.82 : tier === 2 ? 0.96 : 1.08;
    const rearZ = tier === 0 ? -0.7 : tier === 1 ? -0.84 : tier === 2 ? -1.06 : -1.34;
    const cabRoofY = tier === 0 ? 1.0 : tier === 1 ? 1.04 : tier === 2 ? 1.38 : 1.54;
    const cabZ = tier === 2 ? 0.84 : tier === 3 ? 0.92 : 0.42;
    if (vSkin.mod === 'racing') {
      const wingMat = getMat('#f8fafc', { roughness: 0.2, metalness: 0.2 });
      const strutGeo = new THREE.BoxGeometry(0.08, 0.28, 0.12);
      const wingY = isLarge ? 1.14 : cabRoofY;
      [-0.4 * widthScale, 0.4 * widthScale].forEach((sx) => {
        const s = new THREE.Mesh(strutGeo, darkMat);
        s.position.set(sx, wingY - 0.16, rearZ);
        modGrp.add(s);
      });
      const wing = new THREE.Mesh(new THREE.BoxGeometry(1.32 * widthScale, 0.08, 0.34), wingMat);
      wing.position.set(0, wingY, rearZ - 0.04);
      wing.castShadow = true;
      modGrp.add(wing);
      if (isLarge) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.72), wingMat);
        stripe.position.set(0, cabRoofY - 0.02, cabZ);
        modGrp.add(stripe);
      }
    } else if (vSkin.mod === 'eco') {
      const solarMat = getMat('#0284c7', { roughness: 0.15, metalness: 0.65 });
      const panel = new THREE.Mesh(new THREE.BoxGeometry(1.06 * widthScale, 0.06, isLarge ? 0.66 : 0.42), solarMat);
      panel.position.set(0, isLarge ? cabRoofY : 0.76, cabZ);
      const leafGlow = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), modMats.leafGlow);
      leafGlow.position.set(0, isLarge ? cabRoofY + 0.13 : 0.92, cabZ);
      modGrp.add(panel, leafGlow);
    } else if (vSkin.mod === 'cyber') {
      const barBase = new THREE.Mesh(new THREE.BoxGeometry(0.86 * widthScale, 0.09, 0.22), darkMat);
      barBase.position.set(0, isLarge ? cabRoofY + 0.02 : 1.02, cabZ);
      const redL = new THREE.Mesh(new THREE.BoxGeometry(0.3 * widthScale, 0.09, 0.16), modMats.redLight);
      redL.position.set(-0.21 * widthScale, isLarge ? cabRoofY + 0.07 : 1.07, cabZ);
      const blueL = new THREE.Mesh(new THREE.BoxGeometry(0.3 * widthScale, 0.09, 0.16), modMats.blueLight);
      blueL.position.set(0.21 * widthScale, isLarge ? cabRoofY + 0.07 : 1.07, cabZ);
      [-0.78 * widthScale, 0.78 * widthScale].forEach((nx) => {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, isLarge ? 1.85 : 1.15), modMats.cyanNeon);
        strip.position.set(nx, 0.34, 0.0);
        modGrp.add(strip);
      });
      modGrp.add(barBase, redL, blueL);
    } else if (vSkin.mod === 'hover') {
      const thrusterGeo = new THREE.CylinderGeometry(0.16 * widthScale, 0.11 * widthScale, 0.32, 12);
      [-0.36 * widthScale, 0.36 * widthScale].forEach((tx) => {
        const pod = new THREE.Mesh(thrusterGeo, darkMat);
        pod.rotation.x = Math.PI / 2;
        pod.position.set(tx, 0.56, rearZ);
        const jet = new THREE.Mesh(new THREE.SphereGeometry(0.12 * widthScale, 10, 8), modMats.plasma);
        jet.position.set(tx, 0.56, rearZ - 0.16);
        modGrp.add(pod, jet);
      });
      [-0.82 * widthScale, 0.82 * widthScale].forEach((rx) => {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.045, 8, 14), modMats.plasma);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(rx, 0.16, 0.05);
        modGrp.add(ring);
      });
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.44, 0.52), getMat('#facc15', { roughness: 0.18, metalness: 0.65 }));
      fin.position.set(0, isLarge ? cabRoofY + 0.18 : 1.0, cabZ - 0.08);
      modGrp.add(fin);
    }
    g.add(modGrp);
  }

  g.add(cargoGroup);
  g.userData.cargoGroup = cargoGroup;
  scene.add(g);
  return g;
}

function syncCourierCargo(c) {
  const cg = c.mesh.userData.cargoGroup;
  while (cg.children.length > 0) releaseBoxMesh(cg.children[0]);
  const tier = Math.max(0, Math.min(VEHICLE_TIERS.length - 1, c.tier));
  const cols = tier === 0 ? 1 : 2;
  const rows = tier <= 1 ? 1 : tier === 2 ? 2 : 3;
  const perLayer = cols * rows;
  const sx = 0.46;
  const sz = 0.46;
  const scale = tier >= 2 ? 0.86 : 0.75;
  c.boxes.forEach((type, i) => {
    const m = createBoxMesh(type);
    m.scale.setScalar(scale);
    const layer = Math.floor(i / perLayer);
    const rem = i % perLayer;
    const col = rem % cols;
    const row = Math.floor(rem / cols);
    const ox = cols === 1 ? 0 : (col - (cols - 1) / 2) * sx;
    const oz = rows === 1 ? 0 : (row - (rows - 1) / 2) * sz;
    m.position.set(ox, layer * 0.34, oz);
    cg.add(m);
  });
}

let dockBranchesReady = false;
function addCourierSlot(homeX, homeZ) {
  const c = { homeX, homeZ, tier: 0, boxes: [], state: 'waiting', idle: 0, path: [], mesh: createVehicleMesh(0) };
  c.mesh.position.set(homeX, 0, homeZ);
  couriers.push(c);
  createVehicleUpgradePad(c);
  if (dockBranchesReady) syncDockConveyors();
  return c;
}

function getLaneThrottle(c, list, dirX) {
  let minAhead = Infinity;
  for (const o of list) {
    if (o === c || o.state === 'waiting') continue;
    if (Math.abs(o.mesh.position.z - c.mesh.position.z) > 1.1) continue;
    const ahead = (o.mesh.position.x - c.mesh.position.x) * dirX;
    if (ahead > 0 && ahead < minAhead) minAhead = ahead;
  }
  if (minAhead < 2.9) return 0;
  if (minAhead < 3.8) return 0.35;
  return 1;
}

function departCourier(c) {
  c.state = 'outbound';
  c.idle = 0;
  const exitX = state.eastExpanded ? 24.5 : ROAD_EXIT_X;
  c.path = [
    { x: c.homeX, z: LANE_OUT_Z },
    { x: exitX, z: LANE_OUT_Z },
  ];
}

function updateCouriers(dt) {
  couriers.forEach((c) => {
    const tier = VEHICLE_TIERS[Math.max(0, Math.min(VEHICLE_TIERS.length - 1, c.tier))];
    if (c.state === 'waiting') {
      if (c.boxes.length >= tier.cap) {
        departCourier(c);
      } else if (c.boxes.length > 0) {
        c.idle += dt;
        const departDelay = tier.autoDepart || COURIER_AUTO_DEPART;
        if (c.idle >= departDelay) departCourier(c);
      }
      return;
    }

    const target = c.path[0];
    let laneMult = 1;
    if (Math.abs(c.mesh.position.z - LANE_OUT_Z) < 0.7 && Math.abs(target.z - LANE_OUT_Z) < 0.7) {
      laneMult = getLaneThrottle(c, couriers, 1);
    } else if (Math.abs(c.mesh.position.z - LANE_IN_Z) < 0.7 && Math.abs(target.z - LANE_IN_Z) < 0.7) {
      laneMult = getLaneThrottle(c, couriers, -1);
    }
    if (laneMult > 0 && moveTowards(c.mesh, target.x, target.z, tier.speed * state.speedMultiplier * laneMult, dt)) {
      c.path.shift();
    }
    if (c.path.length > 0) return;

    if (c.state === 'outbound') {
      const expressMult = state.megaScannerUnlocked ? 2.05 : 1.55;
      const boxCount = c.boxes.length;
      const earned = Math.round(c.boxes.reduce((sum, b) => sum + tier.pay * (b === 'express' ? expressMult : 1), 0) * getRushDayPayMult());
      depositCashOnDesk(earned);
      state.shippedCount += boxCount;
      if (typeof checkAchievements === 'function') checkAchievements();
      for (let k = 0; k < boxCount; k++) recentShipments.push(elapsed);
      c.boxes = [];
      syncCourierCargo(c);
      spawnFloatingText(new THREE.Vector3(Math.min(c.homeX + 4, 20), 1.5, 7), `💵 +$${earned} ON DESK`, '#86efac');
      playTone(880, 0.12, 'triangle');
      c.state = 'inbound';
      const exitX = state.eastExpanded ? 24.5 : ROAD_EXIT_X;
      c.path = [
        { x: exitX, z: LANE_IN_Z },
        { x: c.homeX, z: LANE_IN_Z },
        { x: c.homeX, z: c.homeZ },
      ];
    } else {
      c.mesh.rotation.y = 0;
      c.state = 'waiting';
      c.idle = 0;
    }
  });
}

function findCourierWithSpace(fromPos) {
  let best = null;
  let bestDist = Infinity;
  couriers.forEach((c) => {
    if (c.state !== 'waiting' || c.boxes.length >= VEHICLE_TIERS[c.tier].cap) return;
    const d = Math.hypot(c.homeX - fromPos.x, c.homeZ - fromPos.z);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  });
  return best;
}

// =====================================================================
// UPGRADE PADS (with 3D labels; must step off & back on to buy again)
// =====================================================================
function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function createLabelSprite(text, color, priceText = null, upkeepAmount = 0) {
  const canvas = document.createElement('canvas');
  const fullH = priceText ? (upkeepAmount > 0 ? 270 : 250) : 140;
  // Half-res canvas (360x135) with 0.5x scale -> 75% less VRAM & 4x faster GPU upload with crisp text!
  canvas.width = 360;
  canvas.height = Math.round(fullH * 0.5);
  const ctx = canvas.getContext('2d');
  ctx.scale(0.5, 0.5);
  const h = fullH;
  // High-contrast solid dark card with bold colored border
  drawRoundRect(ctx, 10, 10, 700, h - 20, 34);
  ctx.fillStyle = 'rgba(11, 17, 32, 0.97)';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 10;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (priceText) {
    // Line 1: Huge, ultra-crisp bold white title with dark outline
    ctx.font = '900 64px Segoe UI, system-ui, sans-serif';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#020617';
    ctx.lineWidth = 10;
    ctx.strokeText(text, 360, 82, 650);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 360, 82, 650);

    if (upkeepAmount > 0) {
      // Side-by-side Gold Price pill + Color-coded Recurring Bill Upkeep pill!
      drawRoundRect(ctx, 44, 144, 290, 84, 24);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.font = '900 54px Segoe UI, system-ui, sans-serif';
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 8;
      ctx.strokeText(priceText, 189, 188, 265);
      ctx.fillStyle = '#fde047';
      ctx.fillText(priceText, 189, 188, 265);

      const upColor = upkeepAmount >= 120 ? '#f87171' : upkeepAmount >= 50 ? '#fb923c' : '#fbbf24';
      const upBg = upkeepAmount >= 120 ? '#450a0a' : upkeepAmount >= 50 ? '#431407' : '#292524';
      const upText = `+$${upkeepAmount}/bill`;
      drawRoundRect(ctx, 354, 144, 322, 84, 24);
      ctx.fillStyle = upBg;
      ctx.fill();
      ctx.strokeStyle = upColor;
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.font = '900 48px Segoe UI, system-ui, sans-serif';
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 7;
      ctx.strokeText(upText, 515, 188, 298);
      ctx.fillStyle = upColor;
      ctx.fillText(upText, 515, 188, 298);
    } else {
      // Prominent high-contrast gold price pill
      drawRoundRect(ctx, 175, 138, 370, 78, 24);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.font = '900 58px Segoe UI, system-ui, sans-serif';
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 8;
      ctx.strokeText(priceText, 360, 179, 340);
      ctx.fillStyle = '#fde047';
      ctx.fillText(priceText, 360, 179, 340);
    }
  } else {
    ctx.font = '900 60px Segoe UI, system-ui, sans-serif';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#020617';
    ctx.lineWidth = 9;
    ctx.strokeText(text, 360, h / 2 + 2, 650);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 360, h / 2 + 2, 650);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sprite.renderOrder = 10;
  sprite.scale.set(priceText ? 3.55 : 2.9, priceText ? (upkeepAmount > 0 ? 1.32 : 1.2) : 0.56, 1);
  return sprite;
}

const pads = [];
const PAD_BASE_GEO = new THREE.CylinderGeometry(0.76, 0.82, 0.04, 28);
const PAD_CORE_GEO = new THREE.CylinderGeometry(0.62, 0.62, 0.046, 28);
const PAD_RING_GEO = new THREE.TorusGeometry(0.7, 0.036, 8, 32);
const PAD_BEAM_GEO = new THREE.CylinderGeometry(0.7, 0.7, 0.24, 28, 1, true);
const PAD_PROG_GEO = new THREE.PlaneGeometry(1.78, 1.78);

function createPadProgressVisual(color) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  ctx.scale(0.75, 0.75);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  const mesh = new THREE.Mesh(PAD_PROG_GEO, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.062;
  mesh.visible = false;
  return { canvas, ctx, tex, mat, mesh, lastStep: -1, color };
}

function drawPadProgress(prog, ratio) {
  const step = Math.round(Math.max(0, Math.min(1, ratio)) * 24);
  if (step === prog.lastStep) return;
  prog.lastStep = step;
  const { ctx, tex, mesh } = prog;
  ctx.clearRect(0, 0, 128, 128);
  if (step <= 0) {
    mesh.visible = false;
    tex.needsUpdate = true;
    return;
  }
  mesh.visible = true;
  const r = 52;
  ctx.beginPath();
  ctx.arc(64, 64, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.lineWidth = 14;
  ctx.stroke();

  const endAngle = -Math.PI / 2 + (step / 24) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(64, 64, r, -Math.PI / 2, endAngle);
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineWidth = 13;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(64, 64, r, -Math.PI / 2, endAngle);
  ctx.strokeStyle = '#4ade80';
  ctx.lineCap = 'round';
  ctx.lineWidth = 8;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(64, 64, 38 * (0.35 + 0.65 * (step / 24)), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(74, 222, 128, 0.28)';
  ctx.fill();

  tex.needsUpdate = true;
}

function createUpgradePad({ x, z, cost, color, label, onBuy, repeatable = false, visibleWhen = null, compact = false, upkeep = 0, getUpkeep = null }) {
  const padGroup = new THREE.Group();
  const frame = new THREE.Mesh(PAD_BASE_GEO, getMat('#1e293b', { roughness: 0.4, metalness: 0.25 }));
  frame.position.y = 0.02;
  frame.receiveShadow = true;
  padGroup.add(frame);

  const coreMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.3,
    roughness: 0.35,
  });
  const core = new THREE.Mesh(PAD_CORE_GEO, coreMat);
  core.position.y = 0.024;
  padGroup.add(core);

  const ringMesh = new THREE.Mesh(PAD_RING_GEO, coreMat);
  ringMesh.rotation.x = Math.PI / 2;
  ringMesh.position.y = 0.045;
  padGroup.add(ringMesh);

  const beamMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.08,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const beam = new THREE.Mesh(PAD_BEAM_GEO, beamMat);
  beam.position.y = 0.16;
  padGroup.add(beam);

  const prog = createPadProgressVisual(color);
  padGroup.add(prog.mesh);

  padGroup.position.set(x, 0, z);
  const shown = !visibleWhen || visibleWhen();
  padGroup.visible = shown;
  scene.add(padGroup);

  const pad = {
    x, z, cost, color, label, upkeep, getUpkeep,
    ring: padGroup, coreMat, beamMat, beam, prog,
    sprite: null, onBuy, repeatable, visibleWhen, compact,
    active: true, armed: true, grace: 0, charge: 0, tickTimer: 0,
  };
  if (compact) padGroup.scale.setScalar(0.72);
  refreshPadLabel(pad);
  pads.push(pad);
  return pad;
}

function refreshPadLabel(pad) {
  if (pad.sprite) {
    scene.remove(pad.sprite);
    pad.sprite.material.map.dispose();
    pad.sprite.material.dispose();
  }
  const rawUpkeepVal = typeof pad.getUpkeep === 'function' ? pad.getUpkeep(pad) : (pad.upkeep || 0);
  const upkeepVal = rawUpkeepVal > 0 ? Math.round(rawUpkeepVal * BILL_COST_MULT) : 0;
  pad.sprite = createLabelSprite(pad.label, pad.color, `$${pad.cost.toLocaleString('en-US')}`, upkeepVal);
  pad.sprite.position.set(pad.x, 1.18, pad.z);
  const shown = !pad.visibleWhen || pad.visibleWhen();
  pad.sprite.visible = shown;
  scene.add(pad.sprite);
}

function removePad(pad) {
  if (!pad.active) return;
  pad.active = false;
  scene.remove(pad.ring);
  if (pad.prog) {
    pad.prog.tex.dispose();
    pad.prog.mat.dispose();
  }
  if (pad.sprite) {
    scene.remove(pad.sprite);
    pad.sprite.material.map.dispose();
    pad.sprite.material.dispose();
  }
}

const PAD_LOCKED_COLOR = new THREE.Color('#334155');
function updatePads(dt = 0.016) {
  const pulse = 0.75 + Math.sin(elapsed * 4.5) * 0.25;
  const graceNeed = IS_SELFTEST ? 0 : PAD_GRACE_TIME;
  const chargeNeed = IS_SELFTEST ? 0.18 : PAD_CHARGE_TIME;

  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad.active) continue;
    const shown = !pad.visibleWhen || pad.visibleWhen();
    if (!shown) {
      if (pad.ring.visible) pad.ring.visible = false;
      if (pad.sprite && pad.sprite.visible) pad.sprite.visible = false;
      pad.armed = true;
      pad.grace = 0;
      pad.charge = 0;
      if (pad.prog) drawPadProgress(pad.prog, 0);
      continue;
    }
    const canAfford = state.cash >= pad.cost;
    if (!pad.ring.visible) pad.ring.visible = true;
    if (pad.sprite && !pad.sprite.visible) pad.sprite.visible = true;

    const hasUpkeepTag = (typeof pad.getUpkeep === 'function' ? pad.getUpkeep(pad) : (pad.upkeep || 0)) > 0;
    const spW = hasUpkeepTag ? 3.55 : 3.45;
    const spH = hasUpkeepTag ? 1.32 : 1.2;
    const sMul = pad.compact ? 0.72 : 1;

    if (!canAfford) {
      pad.armed = true;
      pad.grace = 0;
      if (pad.charge > 0) {
        pad.charge = Math.max(0, pad.charge - dt * 3.0);
        if (pad.prog) drawPadProgress(pad.prog, pad.charge);
      }
      if (pad._visMode !== 'locked') {
        pad._visMode = 'locked';
        pad.ring.scale.setScalar(sMul);
        pad.coreMat.color.copy(PAD_LOCKED_COLOR);
        pad.coreMat.emissive.set(pad.color);
        pad.coreMat.emissiveIntensity = 0.08;
        pad.beamMat.opacity = 0;
        if (pad.sprite) {
          pad.sprite.material.opacity = 0.96;
          pad.sprite.scale.set((spW - 0.25) * sMul, (spH - 0.09) * sMul, 1);
          pad.sprite.position.y = pad.compact ? 1.12 : 1.46;
        }
      }
      continue;
    }

    const onPad = Math.hypot(player.position.x - pad.x, player.position.z - pad.z) < PAD_RADIUS;
    if (pad.sprite) {
      if (pad._visMode === 'locked') {
        pad.sprite.material.opacity = 1.0;
        pad.sprite.scale.set(spW * sMul, spH * sMul, 1);
      }
      pad.sprite.position.y = (pad.compact ? 1.18 : 1.54) + Math.sin(elapsed * 3.6 + pad.x) * 0.04;
    }

    if (!onPad) {
      pad.armed = true;
      pad.grace = 0;
      pad.tickTimer = 0;
      if (pad.charge > 0) {
        pad.charge = Math.max(0, pad.charge - dt * 2.8);
        if (pad.prog) drawPadProgress(pad.prog, pad.charge);
        pad.ring.scale.setScalar(sMul * (1 + pad.charge * 0.08));
      }
      if (pad._visMode !== 'idle') {
        pad._visMode = 'idle';
        pad.ring.scale.setScalar(sMul);
        pad.coreMat.color.set(pad.color);
        pad.coreMat.emissive.set(pad.color);
        pad.beamMat.color.set(pad.color);
      }
      pad.coreMat.emissiveIntensity = 0.25 * pulse + 0.12;
      pad.beamMat.opacity = 0.07 * pulse + 0.04;
      continue;
    }

    if (pad._visMode !== 'active') {
      pad._visMode = 'active';
      pad.coreMat.color.set(pad.color);
      pad.coreMat.emissive.set(pad.color);
      pad.beamMat.color.set(pad.color);
    }
    pad.coreMat.emissiveIntensity = 0.55 + pad.charge * 0.65;
    pad.beamMat.opacity = 0.14 + pad.charge * 0.22;

    if (pad.armed) {
      // 1) Brief walk-over grace prevents accidental charging while running across a pad
      if (pad.grace < graceNeed) {
        pad.grace += dt;
        continue;
      }
      // 2) Smooth radial hold-to-buy charge-up with ascending audio ticks & micro sparkles
      pad.charge = Math.min(1, pad.charge + dt / chargeNeed);
      if (pad.prog) drawPadProgress(pad.prog, pad.charge);
      pad.ring.scale.setScalar(sMul * (1 + pad.charge * 0.14));

      pad.tickTimer += dt;
      if (pad.tickTimer >= 0.15 && pad.charge < 1) {
        pad.tickTimer = 0;
        playTone(460 + pad.charge * 420, 0.05, 'triangle', 0.065);
        spawnBurst(pad.x, 0.25, pad.z, '#4ade80', 2);
      }

      if (pad.charge >= 1) {
        pad.armed = false;
        pad.grace = 0;
        pad.charge = 0;
        pad.tickTimer = 0;
        if (pad.prog) drawPadProgress(pad.prog, 0);
        pad.ring.scale.setScalar(sMul);
        const boughtLabel = pad.label;
        const boughtCost = pad.cost;
        state.cash -= boughtCost;
        state.lastPurchaseLabel = boughtLabel;
        state.lastPurchaseCost = boughtCost;
        state.lastPurchaseTime = elapsed;
        state.purchaseLog.push({ l: boughtLabel, x: Math.round(pad.x * 10), z: Math.round(pad.z * 10) });
        pad.onBuy(pad);
        if (!pad.repeatable) removePad(pad);
        if (typeof saveEmpireProgress === 'function') saveEmpireProgress();
        // Immediate intuitive cash-reserve warning if this buy leaves less cash than upcoming bill!
        const nextBillNow = calcBillAmount();
        const availNow = state.cash + (typeof CASH_DESK !== 'undefined' ? CASH_DESK.amount : 0) + (typeof INTL_CASH_DESK !== 'undefined' ? INTL_CASH_DESK.amount : 0);
        if (!IS_SELFTEST && !(IS_DEBUG_MODE && debugConfig.disableBills) && availNow < nextBillNow && state.billTimer <= 25) {
          spawnFloatingText(
            player.position.clone().add(new THREE.Vector3(0, 2.75, 0)),
            `⚠️ LOW RESERVE! BILL $${nextBillNow} IN ${Math.ceil(state.billTimer)}s`,
            '#fb923c'
          );
        }
      }
    }
  }
}

// Per-slot vehicle quality upgrade (Scooter -> Moto -> Van -> Truck)
function createVehicleUpgradePad(c) {
  if (c.tier >= VEHICLE_TIERS.length - 1) {
    c.upgradePad = null;
    return null;
  }
  const pad = createUpgradePad({
    x: c.homeX + 1.55,
    z: 2.25,
    cost: VEHICLE_TIERS[c.tier].upgradeCost,
    color: '#f59e0b',
    label: `LV.${c.tier + 2} ${VEHICLE_SHORT_NAMES[c.tier + 1]}`,
    getUpkeep: () => Math.max(0, (VEHICLE_UPKEEP[c.tier + 1] || 0) - (VEHICLE_UPKEEP[c.tier] || 0)),
    repeatable: true,
    compact: true,
    onBuy: (p) => {
      if (c.tier >= VEHICLE_TIERS.length - 1) {
        removePad(p);
        c.upgradePad = null;
        return;
      }
      c.tier++;
      const pos = c.mesh.position.clone();
      const rot = c.mesh.rotation.y;
      scene.remove(c.mesh);
      c.mesh = createVehicleMesh(c.tier);
      c.mesh.position.copy(pos);
      c.mesh.rotation.y = rot;
      syncCourierCargo(c);
      spawnBurst(p.x, 1.2, p.z, '#fbbf24', 18);
      spawnFloatingText(new THREE.Vector3(p.x, 1.8, p.z), `🚚 LV.${c.tier + 1} ${VEHICLE_TIERS[c.tier].name.toUpperCase()}!`, '#fbbf24');
      playTone(660, 0.2, 'triangle');
      if (c.tier >= VEHICLE_TIERS.length - 1) {
        removePad(p);
        c.upgradePad = null;
      } else {
        p.cost = VEHICLE_TIERS[c.tier].upgradeCost;
        p.label = `LV.${c.tier + 2} ${VEHICLE_SHORT_NAMES[c.tier + 1]}`;
        refreshPadLabel(p);
      }
    },
  });
  c.upgradePad = pad;
  return pad;
}

// Courier slots: quantity upgrades (2nd unlocks 3rd)
addCourierSlot(2, 3.9);

createUpgradePad({
  x: 6, z: 3.9, cost: 200, color: '#22c55e', label: '2ND COURIER',
  upkeep: VEHICLE_UPKEEP[0] + EXTRA_BAY_RENT,
  visibleWhen: () => calcFleetLevel() >= 2 || state.cash >= 200,
  onBuy: (pad) => {
    addCourierSlot(6, 3.9);
    spawnBurst(pad.x, 1.0, pad.z, '#4ade80', 16);
    spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), '2ND COURIER!', '#4ade80');
    playTone(784, 0.2, 'triangle');
    createUpgradePad({
      x: 10, z: 3.9, cost: 620, color: '#22c55e', label: '3RD COURIER',
      upkeep: VEHICLE_UPKEEP[0] + EXTRA_BAY_RENT,
      visibleWhen: () => calcFleetLevel() >= 5 || state.cash >= 620,
      onBuy: (p) => {
        addCourierSlot(10, 3.9);
        spawnBurst(p.x, 1.0, p.z, '#4ade80', 18);
        spawnFloatingText(new THREE.Vector3(p.x, 1.8, p.z), '3RD COURIER!', '#4ade80');
        playTone(784, 0.2, 'triangle');
      },
    });
  },
});

// Carry Capacity, Walk Speed & Waiting Lounge Capacity scale automatically with Shop/Fleet Level!
function syncLevelBasedPlayerStats(notify = true) {
  const lv = typeof couriers !== 'undefined' ? calcFleetLevel() : 1;
  const targetCarry = lv >= 15 ? 12 : lv >= 10 ? 10 : lv >= 6 ? 8 : lv >= 3 ? 6 : 4;
  const targetSpeedLv = lv >= 15 ? 5 : lv >= 10 ? 4 : lv >= 6 ? 3 : lv >= 3 ? 2 : 1;
  const targetWaitCap = lv >= 17 ? 15 : lv >= 14 ? 13 : lv >= 11 ? 11 : lv >= 8 ? 9 : lv >= 5 ? 7 : lv >= 3 ? 5 : 3;

  if (targetCarry > state.maxCarry || targetSpeedLv > state.playerSpeedLevel) {
    state.maxCarry = Math.max(state.maxCarry, targetCarry);
    state.playerSpeedLevel = Math.max(state.playerSpeedLevel, targetSpeedLv);
    if (notify && typeof player !== 'undefined' && player) {
      spawnFloatingText(
        player.position.clone().add(new THREE.Vector3(0, 2.4, 0)),
        `⚡ CARRY ${state.maxCarry} • SPEED LV.${state.playerSpeedLevel}!`,
        '#c084fc'
      );
      playTone(760, 0.14, 'triangle', 0.1);
    }
  }
  if (targetWaitCap > state.waitingCapacity) {
    state.waitingCapacity = targetWaitCap;
    rebuildWarehouseShell(false);
    if (notify && typeof player !== 'undefined' && player) {
      spawnFloatingText(
        new THREE.Vector3(-15.4, 2.0, 0.5),
        `🛋️ WAITING AREA (${state.waitingCapacity})!`,
        '#60a5fa'
      );
      playTone(680, 0.14, 'triangle', 0.09);
    }
  }
}

const STAFF_MAX_LV = 5;
const STAFF_UPGRADE_COSTS = [0, 340, 780, 1750, 3800];
const STAFF_HAT_COLORS = ['#facc15', '#facc15', '#38bdf8', '#22c55e', '#a855f7', '#fbbf24'];

const STAFF_SPEED_MULTS = [1.0, 1.4, 1.85, 2.35, 2.9];
const STAFF_CARRY_CAPS = [2, 3, 4, 6, 8];

function getStaffSpeedMult() {
  return STAFF_SPEED_MULTS[Math.min(STAFF_SPEED_MULTS.length - 1, Math.max(0, state.staffLevel - 1))];
}

function getHelperCarryCap() {
  return STAFF_CARRY_CAPS[Math.min(STAFF_CARRY_CAPS.length - 1, Math.max(0, state.staffLevel - 1))];
}

const CLERK_MAX_LV = 5;
const CLERK_UPGRADE_COSTS = [220, 360, 760, 1600, 3300];
const CLERK_ACCEPT_TIMES = [2.6, 1.95, 1.4, 0.9, 0.45];

const INTL_CLERK_MAX_LV = 3;
const INTL_CLERK_UPGRADE_COSTS = [4200, 6800, 12500];
const INTL_CLERK_ACCEPT_TIMES = [2.4, 1.45, 0.65];

function getClerkAcceptDuration() {
  const lv = Math.max(1, state.clerkLevel);
  return CLERK_ACCEPT_TIMES[Math.min(CLERK_ACCEPT_TIMES.length - 1, lv - 1)];
}

function getIntlClerkAcceptDuration() {
  const lv = Math.max(1, state.intlClerkLevel);
  return INTL_CLERK_ACCEPT_TIMES[Math.min(INTL_CLERK_ACCEPT_TIMES.length - 1, lv - 1)];
}

function getClerkPatienceShield() {
  if (!state.clerkUnlocked) return 1.0;
  // Receptionist keeps waiting customers calm (scales with Clerk Level!)
  return Math.max(0.2, 0.72 - (Math.max(1, state.clerkLevel) - 1) * 0.13);
}

function getClerkBonusTip() {
  if (!state.clerkUnlocked) return 0;
  return 2 + (Math.max(1, state.clerkLevel) - 1) * 3; // +$2 -> +$5 -> +$8 -> +$11 -> +$14 per box!
}

let clerkNPC = null;
let clerkAnimTimer = 0;
let staffUpgradePad = null;

function spawnStaffUpgradePad() {
  if (staffUpgradePad || state.staffLevel >= STAFF_MAX_LV) return;
  staffUpgradePad = createUpgradePad({
    x: 0.5, z: -8.2, cost: STAFF_UPGRADE_COSTS[state.staffLevel], color: '#14b8a6',
    label: `STAFF LV.${state.staffLevel + 1}`, repeatable: true,
    getUpkeep: () => {
      const cnt = getHiredHelperCount() + (state.intlHelperUnlocked ? 1 : 0) + (state.intlHelper2Unlocked ? 1 : 0);
      return Math.max(1, cnt) * 38;
    },
    onBuy: (pad) => {
      state.staffLevel = Math.min(STAFF_MAX_LV, state.staffLevel + 1);
      spawnBurst(pad.x, 1.2, pad.z, '#2dd4bf', 22);
      spawnFloatingText(
        new THREE.Vector3(pad.x, 1.9, pad.z),
        `STAFF LV.${state.staffLevel}! (${getStaffSpeedMult().toFixed(2)}x SPD • CAP ${getHelperCarryCap()})`,
        '#2dd4bf'
      );
      playFanfare();
      if (helperUpgradePad && helperUpgradePad.active) refreshPadLabel(helperUpgradePad);
      if (state.staffLevel >= STAFF_MAX_LV) {
        removePad(pad);
      } else {
        pad.cost = STAFF_UPGRADE_COSTS[state.staffLevel];
        pad.label = `STAFF LV.${state.staffLevel + 1}`;
        refreshPadLabel(pad);
      }
    },
  });
  if (typeof showTutorialTip === 'function') {
    showTutorialTip(
      '💡 STAFF',
      '👷 Staff Upgrade Unlocked!',
      'Step on STAFF LV.2+ to boost ALL Helpers\' speed & carry cap — note it raises wages per hired Helper!',
      9,
      new THREE.Vector3(staffUpgradePad.x, 0, staffUpgradePad.z)
    );
  }
}

// Cargo Receptionist / Cashier (2nd in the neat upgrade row, right beside Helper!)
const clerkUpgradePad = createUpgradePad({
  x: -6.0, z: -7.2, cost: CLERK_UPGRADE_COSTS[0], color: '#38bdf8', label: 'CLERK', repeatable: true,
  getUpkeep: () => (!state.clerkUnlocked ? 95 : 48),
  onBuy: (pad) => {
    if (!state.clerkUnlocked) {
      state.clerkUnlocked = true;
      state.clerkLevel = 1;
      state.deskLevel = 1;
      applyConveyorLevelStats();
      clerkNPC = createCharacter('#0f172a', '#1e3a8a', '#38bdf8');
      clerkNPC.position.set(dropCounter.x, 0, dropCounter.z - 1.35);
      clerkNPC.rotation.y = 0; // faces customers coming to dropCounter!
      if (skinStateReady) applyCharSkinToMesh(clerkNPC, SKIN_CATALOG.worker[skinState.equipped.worker]);
      // Immediately collect any cash currently piled on the counter register!
      if (CASH_DESK.amount > 0) {
        state.cash += Math.floor(CASH_DESK.amount);
        if (state.cash > state.peakCash) state.peakCash = state.cash;
        CASH_DESK.amount = 0;
        syncCashDeskVisuals();
      }
      pad.cost = CLERK_UPGRADE_COSTS[1];
      pad.label = 'CLERK LV.2';
      refreshPadLabel(pad);
      spawnBurst(dropCounter.x, 1.2, dropCounter.z - 1.0, '#38bdf8', 20);
      spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), `CLERK LV.1 HIRED! (CAP ${dropCounter.max})`, '#38bdf8');
      playFanfare();
    } else {
      state.clerkLevel = Math.min(CLERK_MAX_LV, state.clerkLevel + 1);
      state.deskLevel = Math.min(DESK_MAX_LV, state.clerkLevel);
      applyConveyorLevelStats();
      spawnBurst(dropCounter.x, 1.3, dropCounter.z - 1.0, '#38bdf8', 24);
      spawnFloatingText(
        new THREE.Vector3(pad.x, 1.8, pad.z),
        `CLERK LV.${state.clerkLevel}! (CAP ${dropCounter.max} • FASTER SCALE • +$${getClerkBonusTip()} TIP)`,
        '#38bdf8'
      );
      playFanfare();
      if (state.clerkLevel >= CLERK_MAX_LV) {
        removePad(pad);
      } else {
        pad.cost = CLERK_UPGRADE_COSTS[state.clerkLevel];
        pad.label = `CLERK LV.${state.clerkLevel + 1}`;
        refreshPadLabel(pad);
      }
    }
  },
});

let helperNPC = null;
const extraHelpers = [];
const HELPER_COSTS = [260, 620, 1300, 2400, 4000];
const HELPER_OUTFITS = [
  { shirt: '#f97316', hat: '#facc15' },
  { shirt: '#22c55e', hat: '#f8fafc' },
  { shirt: '#3b82f6', hat: '#fde047' },
  { shirt: '#a855f7', hat: '#f8fafc' },
  { shirt: '#ef4444', hat: '#facc15' },
];
function getHiredHelperCount() {
  return (helperNPC ? 1 : 0) + extraHelpers.length;
}
const helperUpgradePad = createUpgradePad({
  x: -9.5, z: -7.2, cost: HELPER_COSTS[0], color: '#06b6d4', label: 'HELPER 1', repeatable: true,
  getUpkeep: () => 105 + (state.staffLevel - 1) * 38,
  visibleWhen: () => getHiredHelperCount() < Math.min(5, couriers.length),
  onBuy: (pad) => {
    const idx = getHiredHelperCount();
    const outfit = HELPER_OUTFITS[Math.min(HELPER_OUTFITS.length - 1, idx)];
    if (!helperNPC) {
      state.helperUnlocked = true;
      helperNPC = createCharacter(outfit.shirt, '#1e3a8a', outfit.hat);
      helperNPC.position.set(pad.x, 0, pad.z);
      helperNPC.userData.carry = [];
      helperNPC.userData.state = 'collect';
      helperNPC.userData.timer = 0;
      if (skinStateReady) applyCharSkinToMesh(helperNPC, SKIN_CATALOG.worker[skinState.equipped.worker]);
      spawnStaffUpgradePad();
    } else {
      const prefStation = typeof dockOutputs !== 'undefined' && dockOutputs[idx] ? dockOutputs[idx] : null;
      spawnExtraHelper(pad.x, pad.z, outfit.shirt, outfit.hat, prefStation);
      if (staffUpgradePad && staffUpgradePad.active) refreshPadLabel(staffUpgradePad);
    }
    const total = getHiredHelperCount();
    spawnBurst(pad.x, 1.0, pad.z, '#22d3ee', 18);
    spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), `HELPER ${total}/5 HIRED!`, '#22d3ee');
    playFanfare();
    if (total >= 5) {
      removePad(pad);
    } else {
      pad.cost = HELPER_COSTS[total];
      pad.label = `HELPER ${total + 1}`;
      refreshPadLabel(pad);
    }
  },
});

let beltUpgradePad = null;
function spawnConveyorUpgradePad() {
  if (beltUpgradePad || state.conveyorLevel >= CONVEYOR_MAX_LV) return;
  beltUpgradePad = createUpgradePad({
    x: -13.0, z: -7.2, cost: CONVEYOR_UPGRADE_COSTS[state.conveyorLevel], color: '#06b6d4',
    label: `BELT LV.${state.conveyorLevel + 1}`, repeatable: true, upkeep: 58,
    onBuy: (pad) => {
      state.conveyorLevel = Math.min(CONVEYOR_MAX_LV, state.conveyorLevel + 1);
      applyConveyorLevelStats();
      spawnBurst(0, 1.2, -3.0, CONVEYOR_GLOW_COLORS[state.conveyorLevel], 22);
      spawnFloatingText(
        new THREE.Vector3(pad.x, 1.8, pad.z),
        `BELT LV.${state.conveyorLevel}! (${getBeltSpeedMult().toFixed(1)}x SPD • CAP ${stagingTable.max})`,
        '#22d3ee'
      );
      playFanfare();
      if (state.conveyorLevel >= CONVEYOR_MAX_LV) {
        removePad(pad);
      } else {
        pad.cost = CONVEYOR_UPGRADE_COSTS[state.conveyorLevel];
        pad.label = `BELT LV.${state.conveyorLevel + 1}`;
        refreshPadLabel(pad);
      }
    },
  });
}

let conveyorTipShown = false;
const conveyorBuildPad = createUpgradePad({
  x: -13.0, z: -7.2, cost: 260, color: '#eab308', label: 'CONVEYOR', upkeep: 92,
  visibleWhen: () => {
    const canShow = calcFleetLevel() >= 3 || state.helperUnlocked || state.clerkUnlocked;
    if (canShow && !conveyorTipShown && typeof showTutorialTip === 'function' && !state.conveyorUnlocked) {
      conveyorTipShown = true;
      showTutorialTip(
        '💡 CONVEYOR',
        '⚙️ Conveyor Belt Unlocked!',
        'Moves parcels to Dock lanes & draws +14% more customers per belt — watch the +$74/bill power cost!',
        9,
        new THREE.Vector3(-13.0, 0, -7.2)
      );
    }
    return canShow;
  },
  onBuy: (pad) => {
    state.conveyorUnlocked = true;
    state.conveyorLevel = 1;
    beltMesh.visible = true;
    stagingTable.mesh.visible = true;
    applyConveyorLevelStats();
    syncDockConveyors();
    spawnConveyorUpgradePad();
    spawnBurst(0, 1.0, -3, '#facc15', 18);
    spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), 'CONVEYOR LV.1 BUILT!', '#facc15');
    playFanfare();
  },
});

// Desk capacity & weighing speed perks are merged directly into the Clerk / Cashier upgrade!

// Waiting Area capacity now expands automatically with Shop/Fleet Level inside syncLevelBasedPlayerStats!

// =====================================================================
// FACILITY EXPANSION SYSTEM (1-to-1 Dock-Matched Conveyor Output Tree off Hub 1)
// =====================================================================
// extraHelpers is declared above helperUpgradePad so getHiredHelperCount() can read it safely at startup!

// 5 Conveyor Output Tables — 1-to-1 aligned directly behind Dock 1..5 (x = 2, 6, 10, 14, 18; north edge = -1.25)!
const DOCK_XS = [2.0, 6.0, 10.0, 14.0, 18.0];
const dockOutputs = DOCK_XS.map((dx) => createStation(dx, -0.6, 1.8, 1.2, '#22c55e', 3, 9, false));

// Build 5 CAD-aligned conveyor branches rooted on Main Spine (z = -3.0), one per dock!
const dockBranches = [
  // Dock 1 (x = 2): Branches cleanly South off Main Belt T-Junction (2.0, -3.0) -> Output 1 (2.0, -1.25)
  {
    path: [{ x: 2.0, z: -3.0 }, { x: 2.0, z: -1.25 }],
    scanner: null,
    mesh: new THREE.Group(),
    boxes: [],
    output: dockOutputs[0],
  },
  // Dock 2 (x = 6): East from Hub 1 -> T-Junction (6.0, -3.0) -> South to Output 2 (6.0, -1.25)
  {
    path: [{ x: 5.55, z: -3.0 }, { x: 6.0, z: -3.0 }, { x: 6.0, z: -1.25 }],
    scanner: null,
    mesh: new THREE.Group(),
    boxes: [],
    output: dockOutputs[1],
  },
  // Dock 3 (x = 10): East Spine through Gold Scanner (8.0, -3.0) -> T-Junction (10.0, -3.0) -> Output 3 (10.0, -1.25)
  {
    path: [{ x: 5.55, z: -3.0 }, { x: 10.0, z: -3.0 }, { x: 10.0, z: -1.25 }],
    scanner: { x: 8.0, z: -3.0 },
    scannerType: 'gold',
    mesh: new THREE.Group(),
    boxes: [],
    output: dockOutputs[2],
  },
  // Dock 4 (x = 14): East Spine continues -> Corner (14.0, -3.0) -> Output 4 (14.0, -1.25)
  {
    path: [{ x: 5.55, z: -3.0 }, { x: 14.0, z: -3.0 }, { x: 14.0, z: -1.25 }],
    scanner: { x: 8.0, z: -3.0 },
    scannerType: 'gold',
    mesh: new THREE.Group(),
    boxes: [],
    output: dockOutputs[3],
  },
  // Dock 5 (x = 18): North Mega Branch from Hub 1 (4.5, -3.95) -> NW Corner (4.5, -9.0) -> Red Scanner (11.25, -9.0) -> NE Corner (18.0, -9.0) -> Output 5 (18.0, -1.25)
  {
    path: [{ x: 4.5, z: -3.95 }, { x: 4.5, z: -9.0 }, { x: 18.0, z: -9.0 }, { x: 18.0, z: -1.25 }],
    scanner: { x: 11.25, z: -9.0 },
    scannerType: 'mega',
    mesh: new THREE.Group(),
    boxes: [],
    output: dockOutputs[4],
  },
];

// Build CAD-exact flush meshes (0.00 overlap, 0.00 gap, exact ±0.60 junction hub clearance!)
// Branch 0 (Dock 1 — South spur flush from Main Belt's (2.0, -3.0) T-Junction to -1.25)
addBeltSegment(dockBranches[0].mesh, 2.0, -2.4, 2.0, -1.25);

// Branch 1 (Dock 2 — T-Junction flush with Hub 1 right edge -> South spur to -1.25)
addJunctionHub(dockBranches[1].mesh, 6.0, -3.0);
addBeltSegment(dockBranches[1].mesh, 6.0, -2.4, 6.0, -1.25);

// Branch 2 (Dock 3 — Flush East span 6.60..9.40 + Gold Scanner at 8.0 + T-Junction at 10.0 + South spur)
addBeltSegment(dockBranches[2].mesh, 6.6, -3.0, 9.4, -3.0);
addJunctionHub(dockBranches[2].mesh, 10.0, -3.0);
addBeltSegment(dockBranches[2].mesh, 10.0, -2.4, 10.0, -1.25);
[-0.64, 0.64].forEach((sz) => {
  const p = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.35, 0.22), scannerMat);
  p.position.set(8.0, 0.68, -3.0 + sz);
  p.castShadow = true;
  dockBranches[2].mesh.add(p);
});
const arch2Top = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.26, 1.5), scannerMat);
arch2Top.position.set(8.0, 1.38, -3.0);
dockBranches[2].mesh.add(arch2Top);
const arch2Glow = new THREE.Mesh(
  new THREE.BoxGeometry(0.58, 0.1, 0.58),
  new THREE.MeshStandardMaterial({ color: '#facc15', emissive: '#f59e0b', emissiveIntensity: 1.6, roughness: 0.2 })
);
arch2Glow.position.set(8.0, 1.54, -3.0);
dockBranches[2].mesh.add(arch2Glow);

// Branch 3 (Dock 4 — Flush East span 10.60..13.40 + Corner Hub at 14.0 + South spur)
addBeltSegment(dockBranches[3].mesh, 10.6, -3.0, 13.4, -3.0);
addJunctionHub(dockBranches[3].mesh, 14.0, -3.0);
addBeltSegment(dockBranches[3].mesh, 14.0, -2.4, 14.0, -1.25);

// Branch 4 (Dock 5 — Flush North Mega Branch: -3.95..-8.40 -> NW Hub -> 5.10..17.40 -> NE Hub -> -8.40..-1.25)
addBeltSegment(dockBranches[4].mesh, 4.5, -3.95, 4.5, -8.4);
addJunctionHub(dockBranches[4].mesh, 4.5, -9.0);
addBeltSegment(dockBranches[4].mesh, 5.1, -9.0, 17.4, -9.0);
addJunctionHub(dockBranches[4].mesh, 18.0, -9.0);
addBeltSegment(dockBranches[4].mesh, 18.0, -8.4, 18.0, -1.25);
[-0.64, 0.64].forEach((sz) => {
  const p = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.45, 0.24), getMat('#dc2626', { roughness: 0.3 }));
  p.position.set(11.25, 0.72, -9.0 + sz);
  p.castShadow = true;
  dockBranches[4].mesh.add(p);
});
const megaTop = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.28, 1.56), getMat('#ef4444', { roughness: 0.28 }));
megaTop.position.set(11.25, 1.46, -9.0);
dockBranches[4].mesh.add(megaTop);
const megaGlow = new THREE.Mesh(
  new THREE.BoxGeometry(0.65, 0.12, 0.65),
  new THREE.MeshStandardMaterial({ color: '#fde047', emissive: '#facc15', emissiveIntensity: 1.8, roughness: 0.15 })
);
megaGlow.position.set(11.25, 1.64, -9.0);
dockBranches[4].mesh.add(megaGlow);

dockBranches.forEach((br) => {
  br.mesh.visible = false;
  freezeStaticTree(br.mesh, true);
  scene.add(br.mesh);
});
dockBranchesReady = true;

// Physical Dock Auto-Loader mini-conveyors placed cleanly in the side lane beside each dock (zero truck/pad clipping!)
const dockLoadersGroup = new THREE.Group();
DOCK_XS.forEach((dx) => {
  const lg = new THREE.Group();
  const surf = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.16, 1.85),
    new THREE.MeshStandardMaterial({ map: beltTex, roughness: 0.55 })
  );
  surf.position.set(0, 0.36, 0);
  surf.castShadow = true;
  lg.add(surf);
  [-0.23, 0.23].forEach((rx) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.22, 1.9), railMat);
    r.position.set(rx, 0.39, 0);
    lg.add(r);
  });
  lg.position.set(dx - 1.24, 0, 2.75);
  dockLoadersGroup.add(lg);
});
dockLoadersGroup.visible = false;
freezeStaticTree(dockLoadersGroup, true);
scene.add(dockLoadersGroup);

// Sync visible conveyor outputs 1-to-1 with active courier dock slots + scanner glow states!
function syncDockConveyors() {
  const activeCount = state.conveyorUnlocked ? Math.min(couriers.length, dockBranches.length) : 0;
  dockBranches.forEach((br, idx) => {
    br.mesh.visible = idx < activeCount;
    br.output.mesh.visible = idx < activeCount;
    br.active = idx < activeCount;
  });
  // Visually show Gold Scanner & Mega Scanner standby vs active power state!
  arch2Glow.material.color.set(state.line2Unlocked ? '#facc15' : '#475569');
  arch2Glow.material.emissive.set(state.line2Unlocked ? '#f59e0b' : '#1e293b');
  arch2Glow.material.emissiveIntensity = state.line2Unlocked ? 1.6 : 0.2;
  megaGlow.material.color.set(state.megaScannerUnlocked ? '#fde047' : '#475569');
  megaGlow.material.emissive.set(state.megaScannerUnlocked ? '#facc15' : '#1e293b');
  megaGlow.material.emissiveIntensity = state.megaScannerUnlocked ? 1.8 : 0.2;
}

function samplePolyline(pts, dist) {
  let rem = dist;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (rem <= seg || i === pts.length - 2) {
      const t = seg > 0 ? Math.min(1, rem / seg) : 1;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, done: i === pts.length - 2 && rem >= seg - 0.01 };
    }
    rem -= seg;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, z: last.z, done: true };
}

let hubDispatchTimer = 0;
let branchIdx = 0;
let autoLoaderTimer = 0;

function spawnExtraHelper(x, z, shirtColor, hatColor, preferredStation = null) {
  const h = createCharacter(shirtColor, '#1e3a8a', hatColor);
  h.position.set(x, 0, z);
  h.userData.carry = [];
  h.userData.state = 'collect';
  h.userData.timer = 0;
  h.userData.preferredStation = preferredStation;
  if (skinStateReady) applyCharSkinToMesh(h, SKIN_CATALOG.worker[skinState.equipped.worker]);
  extraHelpers.push(h);
  return h;
}

// Stage 2 Trigger Pad: Expand East Wing (appears once player builds starter momentum!)
createUpgradePad({
  x: 10.2, z: -4.2, cost: 1350, color: '#f59e0b', label: 'EXPAND EAST', upkeep: 280,
  visibleWhen: () => couriers.length >= 2 || state.conveyorUnlocked || state.cash >= 700,
  onBuy: (pad) => {
    state.eastExpanded = true;
    rebuildWarehouseShell(true);
    spawnBurst(12, 1.5, -2, '#facc15', 28);
    spawnFloatingText(new THREE.Vector3(pad.x, 2.2, pad.z), 'EAST WING UNLOCKED!', '#fde047');
    playFanfare();

    // Unlock Dock 4 & Dock 5 courier pads
    createUpgradePad({
      x: 14, z: 3.9, cost: 1450, color: '#22c55e', label: '4TH COURIER', upkeep: VEHICLE_UPKEEP[0] + EXTRA_BAY_RENT,
      onBuy: (p) => {
        addCourierSlot(14, 3.9);
        spawnBurst(p.x, 1.0, p.z, '#4ade80', 18);
        spawnFloatingText(new THREE.Vector3(p.x, 1.8, p.z), '4TH COURIER!', '#4ade80');
        playFanfare();
        createUpgradePad({
          x: 18, z: 3.9, cost: 2500, color: '#22c55e', label: '5TH COURIER', upkeep: VEHICLE_UPKEEP[0] + EXTRA_BAY_RENT,
          onBuy: (p2) => {
            addCourierSlot(18, 3.9);
            spawnBurst(p2.x, 1.0, p2.z, '#4ade80', 20);
            spawnFloatingText(new THREE.Vector3(p2.x, 1.8, p2.z), '5TH COURIER!', '#4ade80');
            playFanfare();
          },
        });
      },
    });

    // Unlock Line 2 (Boosts East Spine speed +25% & activates Gold Scanner on Docks 3 & 4!)
    createUpgradePad({
      x: 15.3, z: -2.0, cost: 1300, color: '#eab308', label: 'GOLD SCANNER', upkeep: 95,
      onBuy: (p) => {
        state.line2Unlocked = true;
        syncDockConveyors();
        spawnBurst(8.0, 1.2, -3.0, '#facc15', 24);
        spawnFloatingText(new THREE.Vector3(p.x, 2.0, p.z), 'GOLD SCANNER +25% BELT!', '#fde047');
        playFanfare();
      },
    });

    // Helpers 1..5 now unlock automatically 1-per-Dock via helperUpgradePad!

    // Stage 3 Trigger Pad: Expand North Wing
    createUpgradePad({
      x: 5.5, z: -8.2, cost: 4000, color: '#a855f7', label: 'EXPAND NORTH', upkeep: 580,
      onBuy: (p) => {
        state.northExpanded = true;
        rebuildWarehouseShell(true);
        spawnBurst(5.5, 1.8, -10, '#c084fc', 32);
        spawnFloatingText(new THREE.Vector3(p.x, 2.4, p.z), 'MEGA HUB UNLOCKED! (DOUBLE ORDERS)', '#e879f9');
        playFanfare();

        // North Wing Upgrades: Auto-Loader & Mega Scanner (Helpers 1..5 unlock 1-per-Dock via helperUpgradePad!)
        createUpgradePad({
          x: 2.0, z: -13.0, cost: 4600, color: '#22c55e', label: 'AUTO-LOADER', upkeep: 175,
          onBuy: (ap) => {
            state.autoLoaderUnlocked = true;
            dockLoadersGroup.visible = true;
            spawnBurst(ap.x, 1.2, ap.z, '#4ade80', 24);
            spawnFloatingText(new THREE.Vector3(ap.x, 2.0, ap.z), 'AUTO-LOADERS ACTIVE!', '#4ade80');
            playFanfare();
          },
        });
        createUpgradePad({
          x: 16.0, z: -13.0, cost: 6200, color: '#f59e0b', label: 'MEGA SCANNER', upkeep: 240,
          onBuy: (mp) => {
            state.megaScannerUnlocked = true;
            syncDockConveyors();
            spawnBurst(11.5, 1.6, -9.0, '#fde047', 28);
            spawnFloatingText(new THREE.Vector3(mp.x, 2.0, mp.z), '2.05X EXPRESS VALUE!', '#fde047');
            playFanfare();
          },
        });
      },
    });
  },
});

function pickBestOutputStation(preferred) {
  const active = dockBranches.filter((br) => br.active).map((br) => br.output);
  if (active.length === 0) return state.conveyorUnlocked ? stagingTable : dropCounter;
  if (preferred && active.includes(preferred) && preferred.items.length > 0) return preferred;
  let best = preferred && active.includes(preferred) ? preferred : active[0];
  for (const st of active) {
    if (st.items.length > best.items.length) best = st;
  }
  if (best.items.length === 0 && state.conveyorUnlocked && stagingTable.items.length > 0) {
    return stagingTable;
  }
  return best;
}

function updateBranchBoxes(br, speed, dt) {
  const list = br.boxes;
  const scannerActive =
    (br.scannerType === 'gold' && state.line2Unlocked) ||
    (br.scannerType === 'mega' && state.megaScannerUnlocked);
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i];
    b.dist += speed * dt;
    const p = samplePolyline(br.path, b.dist);
    b.mesh.position.set(p.x, 0.68, p.z);
    if (br.scanner && scannerActive && !b.scanned && Math.abs(p.x - br.scanner.x) < 0.45 && Math.abs(p.z - br.scanner.z) < 0.45) {
      b.scanned = true;
      b.type = 'express';
      b.mesh.material = BOX_MATS.express;
      spawnBurst(br.scanner.x, 1.15, br.scanner.z, br.scannerType === 'mega' ? '#ef4444' : '#fde047', 6);
    }
    if (p.done) {
      if (br.output.items.length < br.output.max) {
        scene.remove(b.mesh);
        list.splice(i, 1);
        br.output.items.push(b.type);
        syncStation(br.output);
      } else {
        b.dist -= speed * dt;
      }
    }
  }
}

function updateExpansionSystems(dt) {
  const activeBranches = dockBranches.filter((br) => br.active);
  // Branches 1..4 are fed from Hub 1 (stagingTable); Branch 0 is fed physically at the (2.0,-3.0) T-junction!
  const hubBranches = dockBranches.slice(1).filter((br) => br.active);
  const spdMult = getBeltSpeedMult();
  const spineBoost = state.line2Unlocked ? 1.25 : 1.0;
  const minSpacing = Math.max(0.38, getBeltGap() + 0.1);
  if (hubBranches.length > 0) {
    hubDispatchTimer += dt;
    const dispatchDelay = Math.max(0.11, 0.28 / (spdMult * spineBoost));
    if (hubDispatchTimer >= dispatchDelay && stagingTable.items.length > 0) {
      for (let attempt = 0; attempt < hubBranches.length; attempt++) {
        const br = hubBranches[(branchIdx + attempt) % hubBranches.length];
        if (br.boxes.every((b) => b.dist > minSpacing)) {
          hubDispatchTimer = 0;
          branchIdx = (branchIdx + attempt + 1) % hubBranches.length;
          const type = stagingTable.items.pop();
          syncStation(stagingTable);
          const mesh = createBoxMesh(type);
          mesh.position.set(br.path[0].x, 0.69, br.path[0].z);
          scene.add(mesh);
          br.boxes.push({ mesh, type, dist: 0, scanned: false });
          break;
        }
      }
    }
  }

  activeBranches.forEach((br, idx) => {
    const branchSpd = (2.6 + idx * 0.15) * spdMult * (idx >= 1 ? spineBoost : 1.0);
    updateBranchBoxes(br, branchSpd, dt);
  });

  // Extra helpers (scale speed & carry capacity with Staff Level!)
  const staffSpd = getStaffSpeedMult();
  const staffCap = getHelperCarryCap() + 1;
  extraHelpers.forEach((h) => {
    const ud = h.userData;
    const spd = 2.5 * state.speedMultiplier * staffSpd;
    ud.timer += dt;
    if (ud.state === 'collect') {
      const src = pickBestOutputStation(ud.preferredStation);
      const arrived = moveTowards(h, src.x, src.z + 1.25, spd, dt);
      if (!arrived || ud.timer < 0.5 / staffSpd) return;
      ud.timer = 0;
      if (src.items.length > 0 && ud.carry.length < staffCap) {
        ud.carry.push(src.items.pop());
        syncStation(src);
        syncCharacterStack(h, ud.carry);
      }
      if (ud.carry.length >= staffCap || (src.items.length === 0 && ud.carry.length > 0)) {
        ud.state = 'deliver';
      }
    } else {
      const target = findCourierWithSpace(h.position);
      if (!target) {
        animateLimbs(h, false);
        return;
      }
      const arrived = moveTowards(h, target.homeX, target.homeZ - 1.55, spd, dt);
      if (!arrived || ud.timer < 0.4 / staffSpd) return;
      ud.timer = 0;
      if (ud.carry.length > 0) {
        target.boxes.push(ud.carry.pop());
        target.idle = 0;
        syncCourierCargo(target);
        syncCharacterStack(h, ud.carry);
      }
      if (ud.carry.length === 0) ud.state = 'collect';
    }
  });

  // Auto-Loader feeds active dock outputs directly onto waiting couriers (scales with Conveyor Level!)
  if (state.autoLoaderUnlocked) {
    autoLoaderTimer += dt;
    const loaderInterval = Math.max(0.42, 1.1 / getBeltSpeedMult());
    if (autoLoaderTimer >= loaderInterval) {
      autoLoaderTimer = 0;
      let loaded = 0;
      for (let idx = 0; idx < dockOutputs.length && loaded < 2; idx++) {
        const src = dockOutputs[idx];
        if (!dockBranches[idx].active || src.items.length === 0) continue;
        const ownCourier = couriers[idx];
        let target = null;
        if (ownCourier && ownCourier.state === 'waiting' && ownCourier.boxes.length < VEHICLE_TIERS[ownCourier.tier].cap) {
          target = ownCourier;
        } else {
          target = findCourierWithSpace(new THREE.Vector3(src.x, 0, src.z));
        }
        if (target) {
          target.boxes.push(src.items.pop());
          target.idle = 0;
          syncStation(src);
          syncCourierCargo(target);
          loaded++;
        }
      }
    }
  }
}

// =====================================================================
// AUTONOMOUS WALL-TO-WALL FORKLIFT (Final Expanded Mega Hub Empty Aisles)
// =====================================================================
const forkliftSystem = new THREE.Group();
forkliftSystem.visible = false;
scene.add(forkliftSystem);

const FORKLIFT_BAYS = [
  { x: -19.4, z: -11.5, stopX: -17.4, stopZ: -11.5, faceRot: -Math.PI / 2, boxes: ['normal', 'normal', 'express'], stackGroup: null },
  { x: -8.0,  z: -15.9, stopX: -8.0,  stopZ: -13.9, faceRot: Math.PI,      boxes: ['normal', 'express'],           stackGroup: null },
  { x: 20.7,  z: -14.9, stopX: 18.7,  stopZ: -14.9, faceRot: Math.PI / 2,  boxes: ['normal', 'normal'],            stackGroup: null },
];

const FL_NODES = [
  { x: -17.4, z: -11.5 }, // 0: Bay 0 stop (West Wall)
  { x: -17.4, z: -13.9 }, // 1: NW corner junction (JW)
  { x: -8.0,  z: -13.9 }, // 2: Bay 1 stop (North Wall / JM)
  { x: -2.0,  z: -14.9 }, // 3: North-East aisle transition (JE)
  { x: 18.7,  z: -14.9 }, // 4: Bay 2 stop (East Wall)
];
const FL_BAY_NODE = [0, 2, 4];

function buildForkliftRoute(fromBayIdx, toBayIdx) {
  const start = FL_BAY_NODE[fromBayIdx];
  const end = FL_BAY_NODE[toBayIdx];
  const pts = [];
  if (start === end) return pts;
  const step = end > start ? 1 : -1;
  for (let i = start + step; step > 0 ? i <= end : i >= end; i += step) {
    pts.push({ x: FL_NODES[i].x, z: FL_NODES[i].z });
  }
  return pts;
}

function syncWallBayVisual(bay) {
  const sg = bay.stackGroup;
  if (!sg) return;
  while (sg.children.length > 0) sg.remove(sg.children[0]);
  bay.boxes.forEach((type, i) => {
    const m = createBoxMesh(type);
    const col = i % 2;
    const row = Math.floor(i / 2);
    m.scale.setScalar(0.92);
    m.position.set(col * 0.48 - 0.24, 0.31 + row * 0.34, (i % 3 === 2 ? 0.14 : -0.1));
    if (bay.boxes.length === 1) m.position.set(0, 0.31, 0);
    sg.add(m);
  });
}

function createWallPalletBay(bay) {
  const g = new THREE.Group();
  // Safety-bordered floor marking
  const zoneBorder = new THREE.Mesh(
    new THREE.PlaneGeometry(1.72, 1.52),
    new THREE.MeshBasicMaterial({ color: '#facc15', transparent: true, opacity: 0.72 })
  );
  zoneBorder.rotation.x = -Math.PI / 2;
  zoneBorder.position.y = 0.022;
  const zoneInner = new THREE.Mesh(
    new THREE.PlaneGeometry(1.48, 1.28),
    new THREE.MeshBasicMaterial({ color: '#334155', transparent: true, opacity: 0.55 })
  );
  zoneInner.rotation.x = -Math.PI / 2;
  zoneInner.position.y = 0.026;
  // Wooden pallet base
  const pallet = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.13, 1.05), getMat('#b4834e', { roughness: 0.78 }));
  pallet.position.y = 0.065;
  pallet.castShadow = true;
  pallet.receiveShadow = true;
  const stackGroup = new THREE.Group();
  g.add(zoneBorder, zoneInner, pallet, stackGroup);
  g.position.set(bay.x, 0, bay.z);
  if (bay.faceRot === -Math.PI / 2 || bay.faceRot === Math.PI / 2) {
    g.rotation.y = Math.PI / 2;
  }
  bay.stackGroup = stackGroup;
  syncWallBayVisual(bay);
  forkliftSystem.add(g);
}

function createForkliftMesh(parentGroup = forkliftSystem) {
  const g = new THREE.Group();
  const yellowMat = getMat('#facc15', { roughness: 0.3, metalness: 0.1 });
  const darkMat = getMat('#1e293b', { roughness: 0.5 });
  const steelMat = getMat('#94a3b8', { roughness: 0.32, metalness: 0.55 });
  const skinMat = getMat('#facc15', { roughness: 0.3 });

  // Industrial chassis + rear counterweight
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.44, 1.48), yellowMat);
  chassis.position.set(0, 0.44, -0.04);
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  const counterweight = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.62, 0.52), darkMat);
  counterweight.position.set(0, 0.56, -0.66);
  counterweight.castShadow = true;

  // 4 heavy wheels
  addWheel(g, -0.6, 0.24, 0.46, 1.0);
  addWheel(g, 0.6, 0.24, 0.46, 1.0);
  addWheel(g, -0.6, 0.22, -0.56, 0.88);
  addWheel(g, 0.6, 0.22, -0.56, 0.88);

  // Overhead roll cage (4 pillars + roof)
  const postGeo = new THREE.BoxGeometry(0.1, 1.12, 0.1);
  [[-0.48, 0.36], [0.48, 0.36], [-0.48, -0.58], [0.48, -0.58]].forEach(([px, pz]) => {
    const post = new THREE.Mesh(postGeo, darkMat);
    post.position.set(px, 1.22, pz);
    post.castShadow = true;
    g.add(post);
  });
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.1, 1.08), darkMat);
  roof.position.set(0, 1.78, -0.11);
  roof.castShadow = true;

  // Flashing amber warning beacon on roof
  const beaconMat = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#f59e0b',
    emissiveIntensity: 1.5,
    roughness: 0.2,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 12), beaconMat);
  beacon.position.set(0, 1.92, -0.32);

  // Seated LEGO operator with orange vest & blue hard hat
  const driverTorso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.5, 0.3), getMat('#f97316', { roughness: 0.35 }));
  driverTorso.position.set(0, 0.94, -0.1);
  const driverHead = new THREE.Mesh(CHAR_GEO.head, skinMat);
  driverHead.scale.setScalar(0.82);
  driverHead.position.set(0, 1.34, -0.08);
  const driverHat = new THREE.Mesh(CHAR_GEO.hatDome, getMat('#2563eb', { roughness: 0.3 }));
  driverHat.scale.setScalar(0.95);
  driverHat.position.set(0, 1.44, -0.08);

  // Twin vertical front mast rails (at +Z front)
  [-0.38, 0.38].forEach((mx) => {
    const mast = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.85, 0.12), darkMat);
    mast.position.set(mx, 1.08, 0.72);
    mast.castShadow = true;
    g.add(mast);
  });
  const mastTop = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.1, 0.12), steelMat);
  mastTop.position.set(0, 1.96, 0.72);

  // Animated lifting fork carriage
  const forkCarriage = new THREE.Group();
  forkCarriage.position.set(0, 0.22, 0.76);
  const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.42, 0.08), steelMat);
  backrest.position.set(0, 0.24, 0.04);
  [-0.24, 0.24].forEach((fx) => {
    const tine = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.78), steelMat);
    tine.position.set(fx, 0.02, 0.42);
    tine.castShadow = true;
    forkCarriage.add(tine);
  });
  const carryPallet = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.08, 0.7), getMat('#b4834e', { roughness: 0.78 }));
  carryPallet.position.set(0, 0.08, 0.46);
  carryPallet.visible = false;
  const cargoGroup = new THREE.Group();
  cargoGroup.position.set(0, 0.28, 0.46);
  forkCarriage.add(backrest, carryPallet, cargoGroup);

  g.add(chassis, counterweight, roof, beacon, driverTorso, driverHead, driverHat, mastTop, forkCarriage);
  g.userData = { forkCarriage, carryPallet, cargoGroup, beaconMat };
  parentGroup.add(g);
  return g;
}

FORKLIFT_BAYS.forEach((bay) => createWallPalletBay(bay));
const forkliftMesh = createForkliftMesh();
forkliftMesh.position.set(FL_NODES[2].x, 0, FL_NODES[2].z);
forkliftMesh.rotation.y = Math.PI;

const forkliftState = {
  active: false,
  phase: 'choose',
  currentBay: 1,
  srcBay: 0,
  dstBay: 2,
  path: [],
  carry: [],
  timer: 0,
  transferred: false,
  forkTargetY: 0.22,
};

function syncForkliftCargo() {
  const { carryPallet, cargoGroup } = forkliftMesh.userData;
  while (cargoGroup.children.length > 0) cargoGroup.remove(cargoGroup.children[0]);
  carryPallet.visible = forkliftState.carry.length > 0;
  forkliftState.carry.forEach((type, idx) => {
    const m = createBoxMesh(type);
    m.scale.setScalar(0.84);
    m.position.set(0, idx * 0.32, 0);
    cargoGroup.add(m);
  });
}

function smoothAngleLerp(cur, target, t) {
  let diff = target - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return cur + diff * Math.min(1, t);
}

function driveTowards(obj, tx, tz, speed, dt) {
  const dx = tx - obj.position.x;
  const dz = tz - obj.position.z;
  const d = Math.hypot(dx, dz);
  if (d <= 0.06) return true;
  const step = Math.min(speed * dt, d);
  obj.position.x += (dx / d) * step;
  obj.position.z += (dz / d) * step;
  obj.rotation.y = smoothAngleLerp(obj.rotation.y, Math.atan2(dx, dz), 10 * dt);
  return d - step <= 0.06;
}

function ensureForkliftActive(silent = false) {
  if (forkliftState.active) return;
  forkliftState.active = true;
  forkliftSystem.visible = true;
  if (!silent) {
    spawnBurst(FL_NODES[2].x, 1.4, FL_NODES[2].z, '#facc15', 22);
    spawnFloatingText(new THREE.Vector3(FL_NODES[2].x, 2.5, FL_NODES[2].z), '🚜 FORKLIFT ONLINE!', '#fde047');
  }
}

function updateForklift(dt) {
  if (!(state.eastExpanded && state.northExpanded)) return;
  ensureForkliftActive(false);

  const ud = forkliftMesh.userData;
  // Pulse roof safety beacon continuously
  ud.beaconMat.emissiveIntensity = 0.7 + Math.abs(Math.sin(elapsed * 6.5)) * 1.4;
  // Smooth fork carriage lift/lower
  ud.forkCarriage.position.y = THREE.MathUtils.lerp(ud.forkCarriage.position.y, forkliftState.forkTargetY, Math.min(1, 7 * dt));

  if (forkliftState.phase === 'choose') {
    const srcCandidates = [0, 1, 2].filter((i) => FORKLIFT_BAYS[i].boxes.length > 0);
    if (srcCandidates.length === 0) return;
    srcCandidates.sort((a, b) => FORKLIFT_BAYS[b].boxes.length - FORKLIFT_BAYS[a].boxes.length);
    const fullSrc = srcCandidates.filter((i) => FORKLIFT_BAYS[i].boxes.length >= 2);
    const pickPool = fullSrc.length > 0 ? fullSrc : srcCandidates;
    const srcIdx = pickPool[Math.floor(Math.random() * pickPool.length)];
    const dstCandidates = [0, 1, 2].filter((i) => i !== srcIdx && FORKLIFT_BAYS[i].boxes.length < 5);
    const fallbackDst = [0, 1, 2].filter((i) => i !== srcIdx);
    const dPool = dstCandidates.length > 0 ? dstCandidates : fallbackDst;
    const dstIdx = dPool[Math.floor(Math.random() * dPool.length)];
    forkliftState.srcBay = srcIdx;
    forkliftState.dstBay = dstIdx;
    forkliftState.path = buildForkliftRoute(forkliftState.currentBay, srcIdx);
    forkliftState.forkTargetY = 0.22;
    forkliftState.phase = 'toPickup';
  } else if (forkliftState.phase === 'toPickup') {
    if (forkliftState.path.length === 0) {
      forkliftState.timer = 0.65;
      forkliftState.transferred = false;
      forkliftState.phase = 'picking';
      return;
    }
    const tgt = forkliftState.path[0];
    if (driveTowards(forkliftMesh, tgt.x, tgt.z, 4.6 * state.speedMultiplier, dt)) {
      forkliftState.path.shift();
    }
  } else if (forkliftState.phase === 'picking') {
    const bay = FORKLIFT_BAYS[forkliftState.srcBay];
    forkliftMesh.rotation.y = smoothAngleLerp(forkliftMesh.rotation.y, bay.faceRot, 10 * dt);
    forkliftState.timer -= dt;
    if (!forkliftState.transferred && forkliftState.timer <= 0.34) {
      forkliftState.transferred = true;
      const takeCount = bay.boxes.length >= 3 ? 2 : 1;
      for (let k = 0; k < takeCount && bay.boxes.length > 0; k++) {
        forkliftState.carry.push(bay.boxes.pop());
      }
      syncWallBayVisual(bay);
      syncForkliftCargo();
      forkliftState.forkTargetY = 0.42;
    } else if (!forkliftState.transferred) {
      forkliftState.forkTargetY = 0.08;
    }
    if (forkliftState.timer <= 0) {
      forkliftState.currentBay = forkliftState.srcBay;
      forkliftState.path = buildForkliftRoute(forkliftState.srcBay, forkliftState.dstBay);
      forkliftState.phase = 'toDrop';
    }
  } else if (forkliftState.phase === 'toDrop') {
    if (forkliftState.path.length === 0) {
      forkliftState.timer = 0.65;
      forkliftState.transferred = false;
      forkliftState.phase = 'dropping';
      return;
    }
    const tgt = forkliftState.path[0];
    if (driveTowards(forkliftMesh, tgt.x, tgt.z, 4.2 * state.speedMultiplier, dt)) {
      forkliftState.path.shift();
    }
  } else if (forkliftState.phase === 'dropping') {
    const bay = FORKLIFT_BAYS[forkliftState.dstBay];
    forkliftMesh.rotation.y = smoothAngleLerp(forkliftMesh.rotation.y, bay.faceRot, 10 * dt);
    forkliftState.timer -= dt;
    if (!forkliftState.transferred && forkliftState.timer <= 0.34) {
      forkliftState.transferred = true;
      while (forkliftState.carry.length > 0) {
        bay.boxes.push(forkliftState.carry.pop());
      }
      syncWallBayVisual(bay);
      syncForkliftCargo();
      forkliftState.forkTargetY = 0.22;
    } else if (!forkliftState.transferred) {
      forkliftState.forkTargetY = 0.08;
    }
    if (forkliftState.timer <= 0) {
      forkliftState.currentBay = forkliftState.dstBay;
      forkliftState.timer = 0.45;
      forkliftState.phase = 'pause';
    }
  } else if (forkliftState.phase === 'pause') {
    forkliftState.timer -= dt;
    if (forkliftState.timer <= 0) forkliftState.phase = 'choose';
  }
}

// =====================================================================
// HELPER AI (serves active dock outputs or stagingTable in early game)
// =====================================================================
function updateHelper(dt) {
  // Animate Cargo Receptionist greeting/stamping motion when active
  if (clerkNPC) {
    if (clerkAnimTimer > 0) {
      clerkAnimTimer = Math.max(0, clerkAnimTimer - dt);
      const l = clerkNPC.userData.limbs;
      if (l) {
        l.rightArm.rotation.x = -1.2 + Math.sin(elapsed * 22) * 0.45;
        l.leftArm.rotation.x = -0.4;
      }
    } else {
      animateLimbs(clerkNPC, false);
    }
  }

  if (!helperNPC) return;
  const h = helperNPC;
  const ud = h.userData;
  const staffSpd = getStaffSpeedMult();
  const cap = getHelperCarryCap();
  const spd = 2.3 * state.speedMultiplier * staffSpd;
  ud.timer += dt;

  if (ud.state === 'collect') {
    const src = pickBestOutputStation(dockBranches[0].active ? dockOutputs[0] : null);
    const arrived = moveTowards(h, src.x, src.z + 1.35, spd, dt);
    if (!arrived || ud.timer < 0.55 / staffSpd) return;
    ud.timer = 0;
    if (src.items.length > 0 && ud.carry.length < cap) {
      ud.carry.push(src.items.pop());
      syncStation(src);
      syncCharacterStack(h, ud.carry);
      playTone(500, 0.04, 'sine', 0.05);
    }
    if (ud.carry.length >= cap || (src.items.length === 0 && ud.carry.length > 0)) {
      ud.state = 'deliver';
    }
  } else {
    const target = findCourierWithSpace(h.position);
    if (!target) {
      animateLimbs(h, false);
      return;
    }
    const arrived = moveTowards(h, target.homeX, target.homeZ - 1.55, spd, dt);
    if (!arrived || ud.timer < 0.45 / staffSpd) return;
    ud.timer = 0;
    if (ud.carry.length > 0) {
      target.boxes.push(ud.carry.pop());
      target.idle = 0;
      syncCourierCargo(target);
      syncCharacterStack(h, ud.carry);
    }
    if (ud.carry.length === 0) ud.state = 'collect';
  }
}

// =====================================================================
// CUSTOMERS (Walk in from OUTSIDE -> Waiting Area -> Patience Bar -> Counter!)
// =====================================================================
const customers = [];
let customerSpawnTimer = 1.4; // Calm opening — first customer walks in promptly!
const PATIENCE_BG_GEO = new THREE.PlaneGeometry(0.92, 0.14);
const PATIENCE_FG_GEO = new THREE.PlaneGeometry(0.86, 0.1);
const PATIENCE_BG_MAT = new THREE.MeshBasicMaterial({ color: '#0f172a', side: THREE.DoubleSide });

function attachPatienceBar(char) {
  const grp = new THREE.Group();
  const bg = new THREE.Mesh(PATIENCE_BG_GEO, PATIENCE_BG_MAT);
  const fgMat = new THREE.MeshBasicMaterial({ color: '#22c55e', side: THREE.DoubleSide });
  const fg = new THREE.Mesh(PATIENCE_FG_GEO, fgMat);
  fg.position.z = 0.01;
  grp.add(bg, fg);
  grp.position.set(0, 2.35, 0);
  char.add(grp);
  char.userData.patienceBar = { grp, fg, fgMat };
}

const WAIT_SEATS = [
  // Row 1 (Seats 0-2): West wall bench / Cozy Sofa facing East
  { x: -19.0, z: 0.3, rotY: Math.PI / 2 },
  { x: -19.0, z: 1.0, rotY: Math.PI / 2 },
  { x: -19.0, z: 1.7, rotY: Math.PI / 2 },
  // Row 2 (Seats 3-5): Middle bench facing East
  { x: -16.25, z: 0.3, rotY: Math.PI / 2 },
  { x: -16.25, z: 1.0, rotY: Math.PI / 2 },
  { x: -16.25, z: 1.7, rotY: Math.PI / 2 },
  // Row 3 (Seats 6-8): Inner bench facing West
  { x: -13.95, z: 0.3, rotY: -Math.PI / 2 },
  { x: -13.95, z: 1.0, rotY: -Math.PI / 2 },
  { x: -13.95, z: 1.7, rotY: -Math.PI / 2 },
  // Row 4 (Seats 9-11): North bench facing South
  { x: -16.0, z: -2.3, rotY: 0 },
  { x: -15.1, z: -2.3, rotY: 0 },
  { x: -14.2, z: -2.3, rotY: 0 },
  // Row 5 (Seats 12-14): South bench facing North
  { x: -16.0, z: 2.8, rotY: Math.PI },
  { x: -15.1, z: 2.8, rotY: Math.PI },
  { x: -14.2, z: 2.8, rotY: Math.PI },
];

function getWaitingSlotPos(slot) {
  return WAIT_SEATS[slot % WAIT_SEATS.length];
}

function assignWaitSlot(c) {
  if (c.userData.waitSlot >= 0) return c.userData.waitSlot;
  const used = new Set(customers.filter((o) => o !== c && o.userData.waitSlot >= 0).map((o) => o.userData.waitSlot));
  for (let i = 0; i < Math.min(state.waitingCapacity, WAIT_SEATS.length); i++) {
    if (!used.has(i)) {
      c.userData.waitSlot = i;
      return i;
    }
  }
  c.userData.waitSlot = 0;
  return 0;
}

function assignCounterSlot(c) {
  if (c.userData.counterSlot >= 0) return c.userData.counterSlot;
  const used = new Set(customers.filter((o) => o !== c && o.userData.counterSlot >= 0).map((o) => o.userData.counterSlot));
  for (let i = 0; i < 3; i++) {
    if (!used.has(i)) {
      c.userData.counterSlot = i;
      return i;
    }
  }
  c.userData.counterSlot = 0;
  return 0;
}

function getLevelWeightScale() {
  const fp = calcFleetPower();
  return 1 + Math.min(1.35, Math.max(0, fp - 1) * 0.036); // Scales with genuine Fleet & Expansion capacity (not idle overhead!)
}

function calcWeightShippingPrice(kg) {
  const base = 4.6 + kg * 1.55;
  return Math.max(1, Math.round(base * getBrandPriceMultiplier() * getRushDayPayMult())); // Brand Value boosts rates; Rush Days are 50% OFF!
}

function getWeighDuration() {
  const clv = Math.max(1, state.clerkLevel);
  const clerkMult = state.clerkUnlocked ? Math.max(0.44, 0.92 - (clv - 1) * 0.12) : 1.0;
  const deskMult = Math.max(0.55, 1.0 - (state.deskLevel - 1) * 0.11);
  return Math.max(0.24, 0.85 * clerkMult * deskMult);
}

function getCustomerWalkSpeed() {
  const lv = typeof couriers !== 'undefined' ? calcFleetLevel() : 1;
  return 3.6 + Math.min(1.2, Math.max(0, lv - 1) * 0.045);
}

function spawnCustomer() {
  const activeCount = customers.filter((c) => c.userData.phase !== 'exiting' && c.userData.phase !== 'leaving').length;
  // Up to 3 customers in the counter/scale queue + waitingCapacity + 1 extra per active Conveyor slot!
  if (activeCount >= 3 + state.waitingCapacity + getActiveConveyorSlots()) return;
  const custColors = ['#ef4444', '#22c55e', '#f97316', '#ec4899', '#3b82f6'];
  const shirtCol = custColors[Math.floor(Math.random() * custColors.length)];
  const c = createCharacter(shirtCol, '#334155');
  attachRandomCustomerHat(c);
  // Spawn OUTSIDE the shop on the front-left sidewalk!
  c.position.set(-14.5, 0, 6.4);
  c.userData.waitSlot = -1;
  c.userData.counterSlot = -1;
  c.userData.sitting = false;
  c.userData.phase = 'entering';
  c.userData.patience =
    (state.customerPatience + (typeof getDecorPatienceBonus === 'function' ? getDecorPatienceBonus() : 0)) *
    getRushDayPatienceMult();
  c.userData.maxPatience = c.userData.patience;
  const dropCount = state.northExpanded && Math.random() < 0.5 ? 2 : 1;
  const expressChance = 0.12 + (state.brandValue / 100) * 0.26; // Higher Brand attracts more high-paying Express parcels!
  c.userData.boxes = Array.from({ length: dropCount }, () => (Math.random() < expressChance ? 'express' : 'normal'));
  c.userData.initialBoxCount = dropCount;
  // Realistic parcel weight (kg) scales smoothly with Fleet Level -> price scales proportionally!
  const wtScale = getLevelWeightScale();
  const totalKg = Number(
    c.userData.boxes
      .reduce((s, t) => s + (t === 'express' ? 2.0 + Math.random() * 4.2 : 1.2 + Math.random() * 4.4) * wtScale, 0)
      .toFixed(1)
  );
  c.userData.weightKg = totalKg;
  c.userData.weighTimer = 0;
  c.userData.weighed = false;
  c.userData.acceptTimer = 0;
  syncCharacterStack(c, c.userData.boxes);
  attachPatienceBar(c);

  // Track if this customer was attracted by an active in-game Ad Campaign!
  if (state.adTier > 0) {
    const adBoost = AD_CAMPAIGNS[state.adTier].flowBoost;
    const totalFlow = Math.max(0.1, getDemandMultiplier());
    if (Math.random() < adBoost / totalFlow) {
      c.userData.fromAd = true;
      state.adCustomersAttracted++;
    }
  }
  customers.push(c);
}

const PATIENCE_COL_GREEN = new THREE.Color('#22c55e');
const PATIENCE_COL_YELLOW = new THREE.Color('#facc15');
const PATIENCE_COL_RED = new THREE.Color('#ef4444');
const REC_COL_GREEN = new THREE.Color('#22c55e');
const REC_EM_GREEN = new THREE.Color('#16a34a');
const REC_COL_BLUE = new THREE.Color('#38bdf8');
const REC_EM_BLUE = new THREE.Color('#0284c7');

function updateCustomers(dt) {
  // Single pass pre-computation (eliminates O(N^2) per-frame array allocations!)
  let activeNow = 0;
  let inServiceLine = 0;
  let walkingToScale = 0;
  let frontCounterCustBefore = null;
  let oldestWaiting = null;
  for (let i = 0; i < customers.length; i++) {
    const o = customers[i];
    const ph = o.userData.phase;
    if (ph !== 'exiting' && ph !== 'leaving') activeNow++;
    if (ph === 'toScale' || ph === 'weighing' || ph === 'toCounter' || ph === 'atCounter') inServiceLine++;
    if (ph === 'toScale') walkingToScale++;
    if (ph === 'atCounter' && !frontCounterCustBefore) frontCounterCustBefore = o;
    if (ph === 'waiting' && !oldestWaiting) oldestWaiting = o;
  }
  if (activeNow === 0 && customerSpawnTimer > 2.2) customerSpawnTimer = 2.2;

  customerSpawnTimer -= dt;
  if (customerSpawnTimer <= 0) {
    const demand = getDemandMultiplier() * (IS_DEBUG_MODE ? debugConfig.customerSpawnMult : PROD_CONFIG.customerSpawnMult);
    const baseInterval = 8.2;
    const convSlots = getActiveConveyorSlots();
    const minInterval = state.rushDay ? 1.05 : Math.max(1.25, 2.3 - convSlots * 0.18);
    customerSpawnTimer = Math.max(minInterval, baseInterval / Math.max(0.45, demand));
    spawnCustomer();
  }

  const walkSpd = getCustomerWalkSpeed();
  const playerAtReception = Math.hypot(player.position.x - RECEPTION_ZONE.x, player.position.z - RECEPTION_ZONE.z) < RECEPTION_ZONE.radius;
  const clerkServing = state.clerkUnlocked;
  const activelyServingFront = !!(frontCounterCustBefore && (playerAtReception || clerkServing) && dropCounter.items.length < dropCounter.max);
  const hasSofaNow = skinStateReady && skinState.decor.includes('sofa');

  for (let i = customers.length - 1; i >= 0; i--) {
    const c = customers[i];
    const ud = c.userData;
    const pb = ud.patienceBar;

    if (pb && pb.grp.visible) pb.grp.lookAt(camera.position);

    if (ud.phase === 'waiting' || ud.phase === 'toScale' || ud.phase === 'toCounter' || ud.phase === 'atCounter') {
      const pauseForCheckout = activelyServingFront && c === frontCounterCustBefore;
      if (!pauseForCheckout) {
        const rate = ud.phase === 'atCounter' ? 1.05 : 1.25;
        ud.patience -= dt * rate * getClerkPatienceShield() * getRushDayDecayMult();
      }
      const ratio = Math.max(0, ud.patience / ud.maxPatience);
      if (pb) {
        pb.fg.scale.x = Math.max(0.01, ratio);
        pb.fg.position.x = -(1 - ratio) * 0.43;
        pb.fgMat.color.copy(ratio > 0.5 ? PATIENCE_COL_GREEN : ratio > 0.25 ? PATIENCE_COL_YELLOW : PATIENCE_COL_RED);
      }
      if (ratio > 0.55) {
        setCharacterMood(c, 'happy', 0);
      } else if (ratio > 0.28) {
        setCharacterMood(c, 'neutral', ((0.55 - ratio) / 0.27) * 0.45);
      } else {
        setCharacterMood(c, 'angry', 0.45 + ((0.28 - ratio) / 0.28) * 0.55);
      }
      if (ud.patience <= 0) {
        if (WEIGH_SCALE.busyBy === c) {
          WEIGH_SCALE.busyBy = null;
          setScaleParcelVisual(null);
          updateScaleDisplay('⚖️ 0.0 kg', '#38bdf8');
        }
        setCharacterSitting(c, false);
        setCharacterMood(c, 'angry', 1);
        ud.waitSlot = -1;
        ud.counterSlot = -1;
        if (ud.phase === 'toScale') walkingToScale = Math.max(0, walkingToScale - 1);
        if (ud.phase !== 'waiting') inServiceLine = Math.max(0, inServiceLine - 1);
        ud.phase = 'exiting';
        if (pb) pb.grp.visible = false;
        state.satisfaction = Math.max(10, state.satisfaction - 8);
        state.happyStreak = 0;
        state.lostCustomers++;
        state.brandValue = Math.max(0, state.brandValue - 3.8);
        checkBrandTierMilestone();
        spawnFloatingText(c.position.clone().add(new THREE.Vector3(0, 2.9, 0)), '💔 ⭐ -', '#f87171');
        spawnFloatingText(c.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '😠 LEFT! (-8% ⭐ -4 🏅)', '#ef4444');
      }
    }

    const scaleSoonFree = !WEIGH_SCALE.busyBy || WEIGH_SCALE.busyBy.userData.weighTimer <= 0.4;
    const canJoinServiceLine = inServiceLine < 3 && walkingToScale === 0 && scaleSoonFree && dropCounter.items.length < dropCounter.max;

    if (ud.phase === 'entering') {
      if (moveTowards(c, -9.0, 4.4, walkSpd, dt)) {
        if (canJoinServiceLine && !oldestWaiting) {
          ud.phase = 'toScale';
          inServiceLine++;
          walkingToScale++;
        } else {
          assignWaitSlot(c);
          ud.phase = 'waiting';
          if (!oldestWaiting) oldestWaiting = c;
        }
      }
    } else if (ud.phase === 'waiting') {
      if (canJoinServiceLine && c === oldestWaiting) {
        setCharacterSitting(c, false);
        ud.waitSlot = -1;
        ud.phase = 'toScale';
        inServiceLine++;
        walkingToScale++;
        oldestWaiting = null;
      } else {
        const slot = assignWaitSlot(c);
        const seat = getWaitingSlotPos(slot);
        if (!ud.sitting) {
          if (moveTowards(c, seat.x, seat.z, walkSpd * 0.95, dt)) {
            c.position.x = seat.x;
            c.position.z = seat.z;
            c.rotation.y = seat.rotY;
            setCharacterSitting(c, true, hasSofaNow && slot < 3 ? 0.24 : 0.18);
          }
        } else {
          c.position.x = seat.x;
          c.position.z = seat.z;
          c.rotation.y = seat.rotY;
          c.position.y = hasSofaNow && slot < 3 ? 0.24 : 0.18;
        }
      }
    } else if (ud.phase === 'toScale') {
      if (ud.sitting) setCharacterSitting(c, false);
      const arrived = moveTowards(c, WEIGH_SCALE.x, WEIGH_SCALE.z + 0.78, walkSpd, dt);
      if (arrived) {
        c.rotation.y = Math.PI; // face the Weighing Scale
        if (!WEIGH_SCALE.busyBy) {
          WEIGH_SCALE.busyBy = c;
          ud.phase = 'weighing';
          ud.weighTimer = getWeighDuration();
          syncCharacterStack(c, []); // put parcel onto the scale platform!
          setScaleParcelVisual(ud.boxes[0] || 'normal');
          const pricePreview = calcWeightShippingPrice(ud.weightKg);
          updateScaleDisplay(`⚖️ ${ud.weightKg.toFixed(1)} kg • $${pricePreview}`, '#22c55e');
          playTone(740, 0.06, 'sine', 0.08);
          spawnFloatingText(
            new THREE.Vector3(WEIGH_SCALE.x, 1.9, WEIGH_SCALE.z),
            `⚖️ ${ud.weightKg.toFixed(1)} kg`,
            '#38bdf8'
          );
        }
      }
    } else if (ud.phase === 'weighing') {
      animateLimbs(c, false);
      ud.weighTimer -= dt;
      if (ud.weighTimer <= 0) {
        WEIGH_SCALE.busyBy = null;
        ud.weighed = true;
        setScaleParcelVisual(null);
        updateScaleDisplay('⚖️ 0.0 kg', '#38bdf8');
        syncCharacterStack(c, ud.boxes); // pick parcel back up to bring to counter/register!
        assignCounterSlot(c);
        ud.phase = 'toCounter';
      }
    } else if (ud.phase === 'toCounter') {
      const slot = assignCounterSlot(c);
      const tx = dropCounter.x - 0.95 + slot * 0.95;
      const arrived = moveTowards(c, tx, dropCounter.z + 1.45, walkSpd, dt);
      if (arrived) {
        c.rotation.y = Math.PI;
        animateLimbs(c, false);
        ud.phase = 'atCounter';
        ud.acceptTimer = 0;
      }
    } else if (ud.phase === 'atCounter') {
      c.rotation.y = Math.PI;
      animateLimbs(c, false);
    } else if (ud.phase === 'exiting' || ud.phase === 'leaving') {
      if (ud.sitting) setCharacterSitting(c, false);
      if (ud.phase === 'exiting') {
        // Walk cleanly out through the dedicated EXIT doorway (-2.8, 5.8)!
        if (moveTowards(c, -2.8, 5.8, walkSpd * 1.05, dt)) ud.phase = 'leaving';
      } else if (moveTowards(c, -22.0, 6.4, walkSpd * 1.1, dt)) {
        disposeCustomer(c);
        customers.splice(i, 1);
      }
    }
  }

  // Reception Desk Acceptance: Player OR hired Clerk MUST accept waiting customer's cargo!
  const frontCounterCust = customers.find((o) => o.userData.phase === 'atCounter');
  if (!RECEPTION_ZONE.sprite) {
    RECEPTION_ZONE.sprite = createLabelSprite('📋 ACCEPT CARGO', '#38bdf8');
    RECEPTION_ZONE.sprite.position.set(RECEPTION_ZONE.x, 1.95, RECEPTION_ZONE.z);
    scene.add(RECEPTION_ZONE.sprite);
  }
  const waitingForPlayer = !!(frontCounterCust && !clerkServing && !playerAtReception);
  RECEPTION_ZONE.sprite.visible = waitingForPlayer;
  if (waitingForPlayer) {
    RECEPTION_ZONE.sprite.position.y = 1.95 + Math.sin(elapsed * 5.2) * 0.1;
  }
  if (RECEPTION_ZONE.matMaterial) {
    if (frontCounterCust && (playerAtReception || clerkServing)) {
      RECEPTION_ZONE.matMaterial.color.copy(REC_COL_GREEN);
      RECEPTION_ZONE.matMaterial.emissive.copy(REC_EM_GREEN);
      RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.85;
    } else if (waitingForPlayer) {
      RECEPTION_ZONE.matMaterial.color.copy(REC_COL_BLUE);
      RECEPTION_ZONE.matMaterial.emissive.copy(REC_EM_BLUE);
      RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.65 + Math.sin(elapsed * 6.0) * 0.35;
    } else {
      RECEPTION_ZONE.matMaterial.color.copy(REC_COL_BLUE);
      RECEPTION_ZONE.matMaterial.emissive.copy(REC_EM_BLUE);
      RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.25;
    }
  }

  if (!RECEPTION_ZONE.progBar) {
    const grp = new THREE.Group();
    const bg = new THREE.Mesh(PATIENCE_BG_GEO, new THREE.MeshBasicMaterial({ color: '#0f172a', side: THREE.DoubleSide }));
    const fgMat = new THREE.MeshBasicMaterial({ color: '#38bdf8', side: THREE.DoubleSide });
    const fg = new THREE.Mesh(PATIENCE_FG_GEO, fgMat);
    fg.position.z = 0.01;
    grp.add(bg, fg);
    grp.position.set(dropCounter.x, 2.25, dropCounter.z - 0.35);
    grp.visible = false;
    scene.add(grp);
    RECEPTION_ZONE.progBar = { grp, fg, fgMat };
  }
  const acceptingNow = !!(frontCounterCust && (playerAtReception || clerkServing) && dropCounter.items.length < dropCounter.max);
  RECEPTION_ZONE.progBar.grp.visible = acceptingNow;
  if (acceptingNow) {
    const ud = frontCounterCust.userData;
    const pb = ud.patienceBar;
    const acceptDuration = playerAtReception && clerkServing ? 0.3 : playerAtReception ? 0.42 : getClerkAcceptDuration() / (state.speedMultiplier > 1 ? 1.35 : 1);
    if (clerkServing) clerkAnimTimer = Math.max(clerkAnimTimer, 0.25);
    ud.acceptTimer = (ud.acceptTimer || 0) + dt;
    const ratio = Math.min(1, Math.max(0.01, ud.acceptTimer / Math.max(0.05, acceptDuration)));
    const rpb = RECEPTION_ZONE.progBar;
    rpb.grp.lookAt(camera.position);
    rpb.fg.scale.x = ratio;
    rpb.fg.position.x = -(1 - ratio) * 0.43;
    rpb.fgMat.color.set(playerAtReception ? '#22c55e' : '#38bdf8');
    if (ud.acceptTimer >= acceptDuration) {
      ud.acceptTimer = 0;
      let dropped = 0;
      while (ud.boxes.length > 0 && dropCounter.items.length < dropCounter.max) {
        dropCounter.items.push(ud.boxes.pop());
        dropped++;
      }
      if (dropped > 0) {
        const clerkTip = getClerkBonusTip();
        const coffeeTip = typeof getDecorTipBonus === 'function' ? getDecorTipBonus() : 0;
        const pRatio = ud.maxPatience > 0 ? Math.max(0, ud.patience / ud.maxPatience) : 1;
        state.happyStreak = pRatio >= 0.35 ? state.happyStreak + 1 : 0;
        const streakBonusMult = state.happyStreak >= 9 ? 1.25 : state.happyStreak >= 6 ? 1.16 : state.happyStreak >= 3 ? 1.08 : 1.0;
        const weightPrice = Math.round(calcWeightShippingPrice(ud.weightKg || 2.5) * streakBonusMult * (dropped / (ud.initialBoxCount || 1)));
        const fee = weightPrice + dropped * (clerkTip + coffeeTip);
        depositCashOnDesk(fee);
        state.satisfaction = Math.min(100, state.satisfaction + (state.clerkUnlocked ? 5 : 3));
        const brandGain = pRatio >= 0.65 ? 1.4 : pRatio >= 0.3 ? 0.7 : 0.2;
        state.brandValue = Math.min(100, state.brandValue + brandGain);
        checkBrandTierMilestone();
        const streakTag = state.happyStreak >= 3 ? ` 🔥x${state.happyStreak}` : '';
        spawnFloatingText(frontCounterCust.position.clone().add(new THREE.Vector3(0, 2.5, 0)), `😍 ❤️ ⭐${streakTag}`, '#facc15');
        spawnBurst(frontCounterCust.position.x, 2.0, frontCounterCust.position.z, state.happyStreak >= 3 ? '#fde047' : '#f472b6', state.happyStreak >= 3 ? 12 : 8);
        if (state.clerkUnlocked) clerkAnimTimer = 0.7;
        playTone(980, 0.08, 'triangle', 0.1);
        spawnFloatingText(
          new THREE.Vector3(CASH_DESK.x, 1.85, CASH_DESK.z),
          `+$${fee} (${(ud.weightKg || 2.5).toFixed(1)}kg)`,
          '#4ade80'
        );
      }
      syncStation(dropCounter);
      syncCharacterStack(frontCounterCust, ud.boxes);
      if (ud.boxes.length === 0) {
        if (pb) pb.grp.visible = false;
        setCharacterMood(frontCounterCust, 'happy', 0);
        ud.waitSlot = -1;
        ud.counterSlot = -1;
        ud.phase = 'exiting';
      }
    }
  }
}

// =====================================================================
// MOVEMENT HELPER
// =====================================================================
function moveTowards(obj, tx, tz, speed, dt) {
  const dx = tx - obj.position.x;
  const dz = tz - obj.position.z;
  const d = Math.hypot(dx, dz);
  if (d <= 0.05) {
    animateLimbs(obj, false);
    return true;
  }
  const step = Math.min(speed * dt, d);
  obj.position.x += (dx / d) * step;
  obj.position.z += (dz / d) * step;
  obj.rotation.y = Math.atan2(dx, dz);
  animateLimbs(obj, true, speed, dt);
  return d - step <= 0.05;
}

// =====================================================================
// INPUT
// =====================================================================
const keys = {};
const PREVENT_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

function clearHeldInputs() {
  for (const k in keys) keys[k] = false;
  if (typeof endJoystick === 'function') endJoystick();
}

function closeTopOverlayModal() {
  const modals = [skinModal, achModal, promoModal, intlModal, dailyModal];
  for (const m of modals) {
    if (m && m.style.display === 'flex') {
      m.style.display = 'none';
      return true;
    }
  }
  if (wheelModal && wheelModal.style.display === 'flex' && !state.wheelSpinning) {
    wheelModal.style.display = 'none';
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (!typing && PREVENT_SCROLL_KEYS.has(e.code)) {
    e.preventDefault(); // Prevent CrazyGames page/iframe scrolling on Arrow/Space keys
  }
  if (typing) return;

  if (!e.repeat && e.code === 'KeyM') {
    toggleUserMute();
    return;
  }
  if (!e.repeat && (e.code === 'Escape' || e.code === 'KeyP')) {
    if (state.adActive || state.bankrupt) return;
    if (e.code === 'Escape' && closeTopOverlayModal()) return;
    togglePauseMenu();
    return;
  }
  keys[e.code] = true;
});
window.addEventListener('keyup', (e) => (keys[e.code] = false));
window.addEventListener('blur', clearHeldInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearHeldInputs();
    if (typeof saveEmpireProgress === 'function') saveEmpireProgress();
  }
  syncAudioContextState();
});

CrazySDK.setAppLifecycleHooks?.({
  onBackground: () => {
    clearHeldInputs();
    if (typeof saveEmpireProgress === 'function') saveEmpireProgress();
    syncAudioContextState();
  },
  onForeground: () => {
    syncAudioContextState();
    if (typeof handleViewportResize === 'function') handleViewportResize();
  },
});

const joyZone = document.getElementById('joystick-zone');
const joyBase = document.getElementById('joystick-base');
const joyKnob = document.getElementById('joystick-knob');
if (joyZone) joyZone.addEventListener('contextmenu', (e) => e.preventDefault());
let joyActive = false;
let joyOrigin = { x: 0, y: 0 };
const joyVec = { x: 0, y: 0 };

joyZone.addEventListener('pointerdown', (e) => {
  joyActive = true;
  joyOrigin = { x: e.clientX, y: e.clientY };
  joyBase.style.display = 'block';
  joyBase.style.left = `${e.clientX}px`;
  joyBase.style.top = `${e.clientY}px`;
  joyKnob.style.transform = 'translate(-50%, -50%)';
});
window.addEventListener('pointermove', (e) => {
  if (!joyActive) return;
  const dx = e.clientX - joyOrigin.x;
  const dy = e.clientY - joyOrigin.y;
  const dist = Math.hypot(dx, dy);
  const clamped = Math.min(dist, 40);
  const angle = Math.atan2(dy, dx);
  joyVec.x = dist > 4 ? (Math.cos(angle) * clamped) / 40 : 0;
  joyVec.y = dist > 4 ? (Math.sin(angle) * clamped) / 40 : 0;
  joyKnob.style.transform = `translate(calc(-50% + ${Math.cos(angle) * clamped}px), calc(-50% + ${Math.sin(angle) * clamped}px))`;
});
function endJoystick() {
  joyActive = false;
  joyVec.x = 0;
  joyVec.y = 0;
  joyBase.style.display = 'none';
}
window.addEventListener('pointerup', endJoystick);
window.addEventListener('pointercancel', endJoystick);

// =====================================================================
// ADS (game fully pauses & mutes while an ad plays)
// =====================================================================
function syncGameplayState() {
  if (!state.adActive && !state.bankrupt && !state.paused) {
    CrazySDK.gameplayStart();
  } else {
    CrazySDK.gameplayStop();
  }
}

CrazySDK.setAdLifecycleHooks({
  onPause: () => {
    state.adActive = true;
    clearHeldInputs();
    syncAudioContextState();
  },
  onResume: () => {
    state.adActive = false;
    syncAudioContextState();
    syncGameplayState();
  },
});

function showRewardedAd(onReward) {
  if (state.adActive) return;
  if (!CrazySDK.adsAvailable) {
    showSysToast('📺 Rewarded ads are currently disabled.');
    return;
  }
  state.adActive = true;
  clearHeldInputs();
  syncAudioContextState();
  CrazySDK.requestRewardedAd(
    () => {
      state.adActive = false;
      syncAudioContextState();
      onReward();
      syncGameplayState();
    },
    (reason) => {
      state.adActive = false;
      syncAudioContextState();
      syncGameplayState();
      if (reason === 'adblock') {
        showSysToast('📺 Ad blocker detected — disable AdBlock to claim ad rewards!');
      } else if (reason === 'dismissed') {
        showSysToast('📺 Watch the full ad to earn the reward!');
      } else if (reason === 'adsDisabled') {
        showSysToast('📺 Ads are unavailable in this mode.');
      } else {
        showSysToast('📺 No ad available right now — try again shortly!');
      }
    }
  );
}

btnAdSpeed.addEventListener('click', () => {
  if (state.speedBoostTimer > 0) return;
  showRewardedAd(() => {
    state.speedMultiplier = 2;
    state.speedBoostTimer = SPEED_AD_DURATION;
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2, 0)), `2X SPEED (${SPEED_AD_DURATION}s)!`, '#fbbf24');
    playTone(784, 0.2, 'triangle');
  });
});

btnAdCash.addEventListener('click', () => {
  if (state.cashAdCooldown > 0) return;
  showRewardedAd(() => {
    const reward = getAdCashReward();
    state.cash += reward;
    state.cashAdCooldown = CASH_AD_COOLDOWN;
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2, 0)), `+$${reward.toLocaleString('en-US')}!`, '#4ade80');
    playTone(880, 0.2, 'triangle');
  });
});

function settleBillPayment(paid, manual = false) {
  const cycleRev = Math.round(state.cycleRevenue);
  const cycleNet = cycleRev - paid;
  state.lastCycleRevenue = cycleRev;
  state.lastCycleBill = paid;
  state.cycleRevenue = 0;
  state.totalBillsPaid += paid;
  state.cash -= paid;
  state.pendingBill = 0;
  state.pendingBreakdown = null;
  billBanner.style.display = 'none';
  const inDebt = state.cash < 0;
  const tag = inDebt
    ? `-$${paid} (DEBT!)`
    : cycleNet >= 0
      ? `-$${paid} ${manual ? 'PAID' : 'BILL'} (NET +$${cycleNet})`
      : `-$${paid} (LOSS -$${Math.abs(cycleNet)}!)`;
  const col = inDebt ? '#ef4444' : cycleNet >= 0 ? '#4ade80' : '#fb923c';
  spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.05, 0)), tag, col);
}

if (btnPayBill) {
  btnPayBill.addEventListener('click', () => {
    if (state.pendingBill <= 0) return;
    settleBillPayment(state.pendingBill, true);
    playTone(520, 0.14, 'triangle');
  });
}

btnAdBill.addEventListener('click', () => {
  if (state.pendingBill <= 0) return;
  showRewardedAd(() => {
    state.lastCycleRevenue = Math.round(state.cycleRevenue);
    state.lastCycleBill = 0;
    state.cycleRevenue = 0;
    state.pendingBill = 0;
    state.pendingBreakdown = null;
    billBanner.style.display = 'none';
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2, 0)), 'BILL WAIVED!', '#4ade80');
    playTone(700, 0.15, 'triangle');
  });
});

// =====================================================================
// BILLS (Realistic Itemized Expenses scaled by Fleet Level & Assets)
// =====================================================================
function updateBills(dt) {
  if (IS_DEBUG_MODE && debugConfig.disableBills) return;
  if (state.pendingBill === 0) {
    state.billTimer -= dt;
    if (state.billTimer <= 0) {
      state.billTimer = getBillingInterval();
      const breakdown = calcExpenseBreakdown();
      state.pendingBreakdown = breakdown;
      state.pendingBill = breakdown.total;
      state.adCustomersAttracted = 0; // reset per-cycle ad customer counter once billed
      state.billGraceTimer = BILL_GRACE;
      billBanner.style.display = 'flex';
      playTone(330, 0.14, 'triangle', 0.07);
    }
  } else {
    if (!tutIsHoldingBill()) state.billGraceTimer -= dt;
    if (state.billGraceTimer <= 0) {
      settleBillPayment(state.pendingBill, false);
    }
  }
}

// =====================================================================
// BANKRUPTCY / INSOLVENCY SYSTEM & REPLAY POST-MORTEM
// =====================================================================
const RUN_META_STORAGE_KEY = 'cargo_empire_meta_v1';
function loadRunMeta() {
  const def = { runs: 1, bestTime: 0, bestLevel: 1, bestShipped: 0 };
  try {
    const raw = CrazySDK.storage.getItem(RUN_META_STORAGE_KEY);
    if (!raw) return def;
    const p = JSON.parse(raw);
    return {
      runs: Math.max(1, Number(p?.runs) || 1),
      bestTime: Math.max(0, Number(p?.bestTime) || 0),
      bestLevel: Math.max(1, Number(p?.bestLevel) || 1),
      bestShipped: Math.max(0, Number(p?.bestShipped) || 0),
    };
  } catch {
    return def;
  }
}
function saveRunMeta(meta) {
  try {
    CrazySDK.storage.setItem(RUN_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {}
}
const runMeta = loadRunMeta();

function getBankruptcyLimit() {
  const lv = typeof couriers !== 'undefined' ? calcFleetLevel() : 1;
  const cap =
    80 +
    Math.max(0, lv - 1) * 12 +
    (state.eastExpanded ? 120 : 0) +
    (state.northExpanded ? 240 : 0) +
    (state.intlUnlocked ? 480 : 0);
  return -Math.round(cap / 10) * 10;
}

function playBankruptSound() {
  [392, 349, 311, 233].forEach((f, i) => {
    setTimeout(() => playTone(f, 0.22, 'sawtooth', 0.1), i * 110);
  });
}

function formatPlayTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function buildBankruptcyDiagnosis() {
  const exp = calcExpenseBreakdown();
  const categories = [
    { key: 'staff', label: '👷 Staff Wages', val: exp.staff },
    { key: 'rent', label: '🏠 Rent & Bays', val: exp.rent },
    { key: 'utilities', label: '⚡ Conveyor & Power', val: exp.utilities },
    { key: 'fleet', label: '🚚 Fleet Upkeep', val: exp.fleet },
    { key: 'ads', label: '📣 Business Ads', val: exp.ads },
  ].sort((a, b) => b.val - a.val);
  const top = categories[0];
  const revRef = Math.max(state.lastCycleRevenue, Math.round(state.cycleRevenue));
  const billRef = state.lastCycleBill || exp.total;
  const spentRecently = state.lastPurchaseLabel && elapsed - state.lastPurchaseTime <= 45;

  let summary = `Last cycle: <b>+$${revRef}</b> earned vs <b>-$${billRef}</b> bill • Biggest drain: <b>${top.label} ($${top.val}/bill)</b>.`;
  let tip = 'Upgrade Vehicle 1 (Moto → Van) first for higher profit per parcel, and keep 1× Bill in cash reserve before buying new upkeep!';

  if (state.adTier > 0 || exp.ads >= exp.total * 0.22) {
    tip = 'Only run Business Ads when your upgraded fleet can serve the surge — ad fees + angry walkouts drain cash fast!';
  } else if (spentRecently && state.lastPurchaseCost >= billRef * 0.8) {
    tip = `Buying "${state.lastPurchaseLabel}" ($${state.lastPurchaseCost}) left no cash buffer for the bill — check the 🧾 timer before big purchases!`;
  } else if (top.key === 'staff') {
    tip = 'Clerk & Helpers carry heavy salaries (+$95–$105/bill). Upgrade vehicle pay first and only hire staff when your hands are overwhelmed!';
  } else if (state.eastExpanded || state.northExpanded) {
    tip = 'Wing expansions add huge fixed rent (+$280–$580/bill). Build strong vehicle margins & 1.5× bill reserve before expanding!';
  } else if (top.key === 'utilities') {
    tip = 'Conveyors & Belt levels have high power bills (+$92/bill). Upgrade your delivery vehicles first so the extra customer flow pays off!';
  } else if (state.lostCustomers >= 4 || state.rushDay) {
    tip = 'Day 3 Rush cuts prices 50%! Save cash ahead of Rush Day and avoid overloading queues so Brand prices stay high.';
  }
  return `<div>📊 ${summary}</div><div class="tip-line">💡 Next Run Tip: ${tip}</div>`;
}

function triggerBankruptcy(reason) {
  if (state.bankrupt) return;
  state.bankrupt = true;
  state.bankruptReason = reason;
  endJoystick();
  if (billBanner) billBanner.style.display = 'none';
  if (skinModal) skinModal.style.display = 'none';
  if (promoModal) promoModal.style.display = 'none';
  if (wheelModal) wheelModal.style.display = 'none';
  if (achModal) achModal.style.display = 'none';
  if (intlModal) intlModal.style.display = 'none';
  if (dailyModal) dailyModal.style.display = 'none';
  if (debugDrawer) debugDrawer.style.display = 'none';
  if (achToastEl) achToastEl.style.display = 'none';
  clearActiveRunSave();
  CrazySDK.gameplayStop();
  playBankruptSound();

  // Update persistent run personal bests (kept across retries to fuel the replay loop!)
  const curLv = calcFleetLevel();
  const isNewBestTime = elapsed > runMeta.bestTime;
  runMeta.bestTime = Math.max(runMeta.bestTime, Math.floor(elapsed));
  runMeta.bestLevel = Math.max(runMeta.bestLevel, curLv);
  runMeta.bestShipped = Math.max(runMeta.bestShipped, state.shippedCount);
  saveRunMeta(runMeta);

  if (bankruptMetaEl) {
    bankruptMetaEl.textContent = `RUN #${runMeta.runs} • BEST: ${formatPlayTime(runMeta.bestTime)}${isNewBestTime && runMeta.runs > 1 ? ' 🏆 NEW!' : ''} • BEST LV.${runMeta.bestLevel}`;
  }
  if (bankruptReasonEl) bankruptReasonEl.textContent = reason;
  if (bankruptStatsEl) {
    const finalBal = Math.trunc(state.cash);
    const expNow = calcExpenseBreakdown().total;
    bankruptStatsEl.innerHTML = `
      <div>⏱️ Survived: <b>${formatPlayTime(elapsed)}</b></div>
      <div>🚚 Fleet Lv.: <b>${curLv}</b></div>
      <div>📬 Shipped: <b>${state.shippedCount.toLocaleString('en-US')}</b></div>
      <div>🧾 Bill / Cycle: <b>-$${expNow.toLocaleString('en-US')}</b></div>
      <div>💰 Total Earned: <b>$${Math.round(state.totalEarned).toLocaleString('en-US')}</b></div>
      <div>💸 Bills Paid: <b>$${Math.round(state.totalBillsPaid).toLocaleString('en-US')}</b></div>
      <div class="wide">📉 Final Balance: ${finalBal < 0 ? '-' : ''}$${Math.abs(finalBal).toLocaleString('en-US')}</div>
    `;
  }
  if (bankruptDiagnosisEl) {
    bankruptDiagnosisEl.innerHTML = buildBankruptcyDiagnosis();
  }
  if (btnRestartGame) {
    btnRestartGame.textContent = `🔄 Start Run #${runMeta.runs + 1} Smarter`;
  }
  if (btnBailoutAd) {
    btnBailoutAd.textContent = `🆘 Bailout +$${getAdCashReward().toLocaleString('en-US')} [AD]`;
    btnBailoutAd.disabled = false;
  }
  if (bankruptModal) bankruptModal.style.display = 'flex';
}

function updateBankruptcy(dt) {
  if (state.bankrupt || IS_SELFTEST || (IS_DEBUG_MODE && debugConfig.disableBills)) return;
  if (state.cash < 0) {
    state.wasInDebt = true;
    const limit = getBankruptcyLimit();
    if (state.cash <= limit) {
      triggerBankruptcy(`Debt exceeded your -$${Math.abs(limit).toLocaleString('en-US')} credit limit!`);
      return;
    }
    state.debtTimer -= dt;
    if (state.debtTimer <= 0) {
      triggerBankruptcy(`Failed to recover from debt within ${BANKRUPT_GRACE}s!`);
      return;
    }
  } else if (state.wasInDebt) {
    state.wasInDebt = false;
    state.debtTimer = BANKRUPT_GRACE;
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '✅ DEBT CLEARED!', '#4ade80');
    playTone(880, 0.14, 'triangle', 0.11);
  }
}

if (btnBailoutAd) {
  btnBailoutAd.addEventListener('click', () => {
    if (!state.bankrupt) return;
    showRewardedAd(() => {
      const bailout = getAdCashReward();
      state.cash = bailout;
      state.pendingBill = 0;
      state.pendingBreakdown = null;
      state.billTimer = getBillingInterval();
      state.bankrupt = false;
      state.wasInDebt = false;
      state.debtTimer = BANKRUPT_GRACE;
      if (billBanner) billBanner.style.display = 'none';
      if (bankruptModal) bankruptModal.style.display = 'none';
      CrazySDK.gameplayStart();
      spawnBurst(player.position.x, 1.8, player.position.z, '#fde047', 26);
      spawnFloatingText(
        player.position.clone().add(new THREE.Vector3(0, 2.3, 0)),
        `🆘 BAILOUT +$${bailout.toLocaleString('en-US')}!`,
        '#4ade80'
      );
      playFanfare();
      saveEmpireProgress();
      updateHUD();
    });
  });
}

function clearAllSerializedData() {
  try {
    CrazySDK.storage.removeItem(DEBUG_STORAGE_KEY);
    CrazySDK.storage.removeItem(RUN_META_STORAGE_KEY);
    CrazySDK.storage.removeItem(SETTINGS_STORAGE_KEY);
    CrazySDK.storage.removeItem(EMPIRE_SAVE_KEY);
    CrazySDK.storage.removeItem(DAILY_STORAGE_KEY);
    if (typeof TUTORIAL_STORAGE_KEY === 'string') CrazySDK.storage.removeItem(TUTORIAL_STORAGE_KEY);
    if (typeof SKIN_STORAGE_KEY === 'string') CrazySDK.storage.removeItem(SKIN_STORAGE_KEY);
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('cargo_empire_')) keysToRemove.push(k);
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {}
  Object.assign(debugConfig, getDefaultDebugConfig());
}

if (btnRestartGame) {
  btnRestartGame.addEventListener('click', () => {
    if (state.adActive) return;
    // Advance run counter & keep tutorial completed so Run #2+ starts straight into the action!
    clearActiveRunSave();
    runMeta.runs += 1;
    saveRunMeta(runMeta);
    try {
      CrazySDK.storage.setItem(TUTORIAL_STORAGE_KEY, 'done');
    } catch {}
    // Natural break: show CrazyGames Midgame ad (platform manages frequency caps automatically)
    CrazySDK.requestMidgameAd(() => {
      location.reload(); // preserves CrazyGames iframe query parameters
    });
  });
}

// =====================================================================
// PLAYER
// =====================================================================
function pushOutOfAABB(pos, cx, cz, hx, hz, r) {
  const dx = pos.x - cx;
  const dz = pos.z - cz;
  const ox = hx + r - Math.abs(dx);
  const oz = hz + r - Math.abs(dz);
  if (ox > 0 && oz > 0) {
    if (ox < oz) {
      pos.x += dx >= 0 ? ox : -ox;
    } else {
      pos.z += dz >= 0 ? oz : -oz;
    }
  }
}

function resolvePlayerObstacles(pos) {
  const r = 0.4;
  // Domestic Reception Drop Counter & Weigh Scale
  if (typeof dropCounter !== 'undefined' && dropCounter) {
    pushOutOfAABB(pos, dropCounter.x, dropCounter.z, 1.5, 0.52, r);
  }
  if (typeof WEIGH_SCALE !== 'undefined' && WEIGH_SCALE) {
    pushOutOfAABB(pos, WEIGH_SCALE.x, WEIGH_SCALE.z, 0.48, 0.48, r);
  }
  // Conveyor Staging Table & Dock Output Tables (when unlocked/visible)
  if (state.conveyorUnlocked && typeof stagingTable !== 'undefined' && stagingTable) {
    pushOutOfAABB(pos, stagingTable.x, stagingTable.z, 0.95, 0.8, r);
  }
  if (typeof dockOutputs !== 'undefined' && Array.isArray(dockOutputs)) {
    for (let i = 0; i < dockOutputs.length; i++) {
      const st = dockOutputs[i];
      if (st && st.mesh && st.mesh.visible) {
        pushOutOfAABB(pos, st.x, st.z, 0.72, 0.65, r);
      }
    }
  }
  // Back-west Cargo Storage Racks collision (when North expanded or Tier 4)
  if (state.northExpanded || getShopDesignTier() >= 4) {
    const backRackZ = state.northExpanded ? -15.4 : -8.9;
    pushOutOfAABB(pos, -17.0, backRackZ, 1.4, 0.5, r);
    pushOutOfAABB(pos, -13.0, backRackZ, 1.4, 0.5, r);
    if (state.northExpanded) {
      pushOutOfAABB(pos, -16.0, -11.6, 1.4, 0.5, r);
    }
  }

  // Waiting Lounge Benches / Sofa
  pushOutOfAABB(pos, -19.25, 1.0, 0.36, 1.24, r);
  if (state.waitingCapacity > 3) pushOutOfAABB(pos, -16.5, 1.0, 0.36, 1.24, r);
  if (state.waitingCapacity > 6) pushOutOfAABB(pos, -13.7, 1.0, 0.36, 1.24, r);
  if (state.waitingCapacity > 9) pushOutOfAABB(pos, -15.1, -2.55, 1.44, 0.34, r);
  if (state.waitingCapacity > 12) pushOutOfAABB(pos, -15.1, 3.05, 1.44, 0.34, r);

  // International Cargo Counter, Scale & Pallet Bays (when unlocked)
  if (state.intlUnlocked && typeof intlDropCounter !== 'undefined' && intlDropCounter) {
    pushOutOfAABB(pos, intlDropCounter.x, intlDropCounter.z, 1.5, 0.52, r);
  }
  if (state.intlUnlocked && typeof INTL_WEIGH_SCALE !== 'undefined' && INTL_WEIGH_SCALE.ready) {
    pushOutOfAABB(pos, INTL_WEIGH_SCALE.x, INTL_WEIGH_SCALE.z, 0.48, 0.48, r);
  }
  if (state.intlUnlocked && state.intlConveyorUnlocked && typeof intlStaging !== 'undefined' && intlStaging) {
    pushOutOfAABB(pos, intlStaging.x, intlStaging.z, 1.05, 0.85, r);
  }
  if (state.intlUnlocked && typeof intlPalletZones !== 'undefined') {
    for (let i = 0; i < intlPalletZones.length; i++) {
      const pz = intlPalletZones[i];
      pushOutOfAABB(pos, pz.x, pz.z, 0.65, 0.58, r);
    }
  }
}

let actionTimer = 0;
function updatePlayer(dt) {
  let mx = joyVec.x;
  let mz = joyVec.y;
  if (keys.KeyW || keys.ArrowUp) mz -= 1;
  if (keys.KeyS || keys.ArrowDown) mz += 1;
  if (keys.KeyA || keys.ArrowLeft) mx -= 1;
  if (keys.KeyD || keys.ArrowRight) mx += 1;
  const mLen = Math.hypot(mx, mz);
  if (mLen > 0.05) {
    mx /= Math.max(mLen, 1);
    mz /= Math.max(mLen, 1);
    const speed = getPlayerBaseSpeed() * state.speedMultiplier * (IS_DEBUG_MODE ? debugConfig.playerSpeedMult : PROD_CONFIG.playerSpeedMult);
    player.position.x = THREE.MathUtils.clamp(player.position.x + mx * speed * dt, bounds.minX, bounds.maxX);
    let minPz = bounds.minZ;
    let maxPz = bounds.maxZ;
    if (state.intlUnlocked && player.position.x >= 25.2) {
      minPz = -12.4;
      maxPz = 4.8;
    } else if (state.intlUnlocked && player.position.x > 21.4 && player.position.x < 25.2) {
      minPz = -1.7;
      maxPz = 1.7;
    }
    player.position.z = THREE.MathUtils.clamp(player.position.z + mz * speed * dt, minPz, maxPz);
    resolvePlayerObstacles(player.position);
    player.position.x = THREE.MathUtils.clamp(player.position.x, bounds.minX, bounds.maxX);
    player.position.z = THREE.MathUtils.clamp(player.position.z, minPz, maxPz);
    player.rotation.y = Math.atan2(mx, mz);
    animateLimbs(player, true, speed, dt);
  } else {
    animateLimbs(player, false);
  }

  actionTimer += dt;
  if (actionTimer < 0.11) return;
  actionTimer = 0;

  const near = (o, r) => Math.hypot(player.position.x - o.x, player.position.z - o.z) < r;

  // Manually collect physical 3D cash pile from Domestic OR International Counter Register!
  if (CASH_DESK.amount > 0 && near({ x: dropCounter.x, z: dropCounter.z }, 2.75)) {
    const collected = Math.floor(CASH_DESK.amount);
    CASH_DESK.amount = 0;
    state.cash += collected;
    if (state.cash > state.peakCash) state.peakCash = state.cash;
    syncCashDeskVisuals();
    spawnBurst(CASH_DESK.x, 1.35, CASH_DESK.z, '#4ade80', collected >= 250 ? 22 : 12);
    spawnFloatingText(new THREE.Vector3(CASH_DESK.x, 2.0, CASH_DESK.z), `+$${collected.toLocaleString('en-US')} COLLECTED!`, '#86efac');
    if (collected >= 250) {
      playFanfare();
    } else {
      playTone(880, 0.09, 'triangle', 0.11);
      setTimeout(() => playTone(1175, 0.11, 'triangle', 0.1), 65);
    }
    return;
  }
  if (state.intlUnlocked && INTL_CASH_DESK.amount > 0 && intlDropCounter && near({ x: intlDropCounter.x, z: intlDropCounter.z }, 2.75)) {
    const collected = Math.floor(INTL_CASH_DESK.amount);
    INTL_CASH_DESK.amount = 0;
    state.cash += collected;
    if (state.cash > state.peakCash) state.peakCash = state.cash;
    syncIntlCashDeskVisuals();
    spawnBurst(INTL_CASH_DESK.x, 1.3, INTL_CASH_DESK.z, '#facc15', 22);
    spawnFloatingText(new THREE.Vector3(INTL_CASH_DESK.x, 2.0, INTL_CASH_DESK.z), `✈️ +$${collected.toLocaleString('en-US')} INTL!`, '#fde047');
    if (collected >= 400) {
      playFanfare();
    } else {
      playTone(920, 0.09, 'triangle', 0.11);
      setTimeout(() => playTone(1245, 0.11, 'triangle', 0.1), 65);
    }
    return;
  }

  // Pick up from Domestic OR International counters/outputs
  const pickupStations = [
    dropCounter,
    ...(state.conveyorUnlocked ? [stagingTable] : []),
    ...dockOutputs.filter((_, idx) => dockBranches[idx].active),
    ...(state.intlUnlocked && intlDropCounter ? [intlDropCounter] : []),
    ...(state.intlConveyorUnlocked && intlStaging ? [intlStaging] : []),
  ];
  for (const src of pickupStations) {
    if (near(src, 2.4) && state.carry.length < state.maxCarry && src.items.length > 0) {
      state.carry.push(src.items.pop());
      syncStation(src);
      syncCharacterStack(player, state.carry);
      playTone(520, 0.06);
      return;
    }
  }

  // Drop onto nearby International Pallet Bay (for Forklifts to pick up & load onto trucks!)
  if (state.intlUnlocked && state.carry.length > 0 && typeof intlPalletZones !== 'undefined') {
    for (const pz of intlPalletZones) {
      if (pz.items.length < pz.max && near(pz, 1.95)) {
        pz.items.push(state.carry.pop());
        syncIntlPallet(pz);
        syncCharacterStack(player, state.carry);
        playTone(580, 0.06);
        return;
      }
    }
  }

  // Load one box onto a nearby waiting Domestic OR International courier
  if (state.carry.length > 0) {
    for (const c of [...couriers, ...intlCouriers]) {
      if (c.state !== 'waiting' || c.boxes.length >= VEHICLE_TIERS[c.tier].cap) continue;
      if (near({ x: c.homeX, z: c.homeZ }, LOAD_RADIUS)) {
        c.boxes.push(state.carry.pop());
        c.idle = 0;
        syncCharacterStack(player, state.carry);
        syncCourierCargo(c);
        playTone(600, 0.06);
        return;
      }
    }
  }
}

// =====================================================================
// MAIN LOOP
// =====================================================================
const clock = new THREE.Clock();
let hudThrottleTimer = 0;
let autoSaveTimer = 0;
let shadowFrameCounter = 0;
let lowFpsAccum = 0;
let autoLowGfxApplied = false;

function animate() {
  requestAnimationFrame(animate);
  if (document.hidden) return; // Zero GPU burn when browser tab is backgrounded!
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const dt = rawDt * state.timeScale;

  if (state.adActive || state.bankrupt || state.paused) {
    if (forceRenderStaticFrame) {
      forceRenderStaticFrame = false;
      renderer.render(scene, camera);
    }
    return; // Zero wasted GPU renders while frozen on pause, ad, or bankruptcy screen
  }
  forceRenderStaticFrame = true;

  // Throttle dynamic shadow map refresh to every 3rd frame (~20 Hz) -> massive GPU relief!
  if (renderer.shadowMap.enabled) {
    shadowFrameCounter++;
    if (shadowFrameCounter >= 3) {
      shadowFrameCounter = 0;
      renderer.shadowMap.needsUpdate = true;
    }
  }

  // Auto-adaptive performance guard: if sustained FPS drops < 30 for 2.5s, switch cleanly to Performance graphics
  if (!userSettings.lowGfx && !autoLowGfxApplied && rawDt > 0.034) {
    lowFpsAccum += rawDt;
    if (lowFpsAccum >= 2.5) {
      autoLowGfxApplied = true;
      applyGraphicsQuality(true);
      updateSettingsUI();
    }
  } else {
    lowFpsAccum = Math.max(0, lowFpsAccum - rawDt * 0.5);
  }

  elapsed += dt;

  // Gentle cloud drift
  clouds.forEach((cl, i) => {
    cl.position.x += (0.25 + (i % 3) * 0.1) * dt;
    if (cl.position.x > 32) cl.position.x = -32;
  });

  if (state.speedBoostTimer > 0) {
    state.speedBoostTimer -= dt;
    if (state.speedBoostTimer <= 0) {
      state.speedBoostTimer = 0;
      state.speedMultiplier = 1;
    }
  }
  if (state.cashAdCooldown > 0) state.cashAdCooldown = Math.max(0, state.cashAdCooldown - dt);
  if (state.wheelCooldown > 0) state.wheelCooldown = Math.max(0, state.wheelCooldown - dt);

  // Timed Business Ad Campaign countdown
  if (state.adTier > 0) {
    state.adTimer -= dt;
    if (state.adTimer <= 0) {
      state.adTier = 0;
      state.adTimer = 0;
      spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '📣 AD CAMPAIGN ENDED', '#94a3b8');
      playTone(420, 0.12, 'triangle', 0.08);
    }
  }

  // In-Game Day Counter progression (Every 3rd day: 50% OFF Rush Day with massive crowds!)
  state.dayTimer += dt;
  if (state.dayTimer >= DAY_DURATION) {
    state.dayTimer -= DAY_DURATION;
    state.gameDay++;
    const wasRush = state.rushDay;
    state.rushDay = state.gameDay >= 3 && state.gameDay % 3 === 0;
    if (state.rushDay) {
      // Also grant Rush Day extra patience to customers already waiting inside!
      const boost = getRushDayPatienceMult();
      [...customers, ...intlCustomers].forEach((cust) => {
        if (cust.userData && cust.userData.patience > 0) {
          cust.userData.maxPatience *= boost;
          cust.userData.patience = Math.min(cust.userData.maxPatience, cust.userData.patience * boost);
        }
      });
      spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.7, 0)), `🔥 DAY ${state.gameDay}: 50% OFF RUSH DAY!`, '#fb923c');
      spawnBurst(player.position.x, 1.5, player.position.z, '#ef4444', 20);
      playFanfare();
    } else {
      spawnFloatingText(
        player.position.clone().add(new THREE.Vector3(0, 2.5, 0)),
        wasRush ? `☀️ DAY ${state.gameDay} • NORMAL PRICES!` : `☀️ DAY ${state.gameDay}!`,
        '#fde047'
      );
      playTone(660, 0.14, 'triangle', 0.09);
    }
  }

  updateBills(dt);
  updateBankruptcy(dt);
  updatePlayer(rawDt); // Player movement stays smooth & controllable even at 5x Debug time scale!
  updatePads(rawDt);
  updateConveyor(dt);
  updateExpansionSystems(dt);
  updateForklift(dt);
  updateBursts(rawDt);
  updateCouriers(dt);
  updateHelper(dt);
  updateCustomers(dt);
  updateBrandValue(dt);
  if (state.intlUnlocked) updateInternationalShop(dt);
  updateTutorial(rawDt);
  autoSaveTimer += rawDt;
  if (autoSaveTimer >= 8.0) {
    autoSaveTimer = 0;
    saveEmpireProgress();
  }
  hudThrottleTimer += rawDt;
  if (hudThrottleTimer >= 0.1) {
    hudThrottleTimer = 0;
    syncLevelBasedPlayerStats(true);
    updateHUD();
  }

  if (shellPopTimer > 0) {
    shellPopTimer = Math.max(0, shellPopTimer - rawDt);
    const s = 1 + Math.sin((shellPopTimer / 0.35) * Math.PI) * 0.035;
    warehouseShellGroup.scale.set(s, 1, s);
  } else {
    warehouseShellGroup.scale.set(1, 1, 1);
  }

  // 3/4 isometric diorama camera centered cleanly on the player
  const isoX = -4.2;
  camera.position.x = THREE.MathUtils.lerp(camera.position.x, player.position.x + isoX, 6 * rawDt);
  camera.position.y = THREE.MathUtils.lerp(camera.position.y, camTarget.y, 3 * rawDt);
  camera.position.z = THREE.MathUtils.lerp(camera.position.z, player.position.z + camTarget.z, 6 * rawDt);
  camera.lookAt(camera.position.x - isoX, 0, camera.position.z - camTarget.z);

  renderer.render(scene, camera);
}

function handleViewportResize() {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  forceRenderStaticFrame = true;
}
window.addEventListener('resize', handleViewportResize);
window.addEventListener('orientationchange', () => {
  handleViewportResize();
  setTimeout(handleViewportResize, 120);
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', handleViewportResize);
}

// =====================================================================
// ADJACENT INTERNATIONAL CARGO PLOT (Endgame Air-Freight Hub — 2.8x Payouts + Customs Bonuses!)
// =====================================================================
const INTL_CASH_DESK = { x: 29.55, z: -3.28, stackX: 29.48, stackZ: -2.62, amount: 0, meshes: [], labelSprite: null };
const INTL_RECEPTION_ZONE = { x: 30.5, z: -4.3, radius: 2.35, matMaterial: null, sprite: null };
const INTL_WEIGH_SCALE = { x: 28.0, z: -1.65, ready: false, busyBy: null, screenMat: null, parcelGroup: null };
const INTL_BELT_MAX_LV = 3;
const INTL_BELT_UPGRADE_COSTS = [0, 6500, 13000];
const INTL_VEHICLE_COST_MULT = 3.5;
const intlCouriers = [];
const intlCustomers = [];
const intlBeltBoxes = [];
const intlPalletZones = [];
const intlForklifts = [];
let intlRadarMesh = null;
const AIRPLANE_SHORT_NAMES = ['PROP PLANE', 'TURBOPROP', 'CARGO JET', 'JUMBO 747'];
let intlDropCounter = null;
let intlStaging = null;
let intlBeltGroup = null;
let intlClerkNPC = null;
let intlClerkAnimTimer = 0;
let intlHelperNPC = null;
let intlHelper2NPC = null;
let intlBeltUpgradePad = null;
let intlCustomerTimer = 2.5;
let intlBeltSpawnTimer = 0;
let intlAutoLoaderTimer = 0;

function getIntlBeltMult() {
  return 1 + Math.max(0, state.intlConveyorLevel - 1) * 0.15; // 1.0x -> 1.15x -> 1.30x Customs Priority value!
}

function getIntlClerkTip() {
  if (!state.intlClerkUnlocked) return 0;
  return 16 + (Math.max(1, state.intlClerkLevel) - 1) * 14;
}

function syncIntlCashDeskVisuals() {
  while (INTL_CASH_DESK.meshes.length > 0) scene.remove(INTL_CASH_DESK.meshes.pop());
  if (INTL_CASH_DESK.labelSprite) {
    scene.remove(INTL_CASH_DESK.labelSprite);
    INTL_CASH_DESK.labelSprite.material.map.dispose();
    INTL_CASH_DESK.labelSprite.material.dispose();
    INTL_CASH_DESK.labelSprite = null;
  }
  if (INTL_CASH_DESK.amount <= 0) return;
  const bundles = Math.min(20, Math.max(1, Math.ceil(INTL_CASH_DESK.amount / 35)));
  for (let i = 0; i < bundles; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2) % 2;
    const layer = Math.floor(i / 4);
    const m = createCashBundleMesh();
    m.position.set(INTL_CASH_DESK.stackX + col * 0.36, 0.96 + layer * 0.085, INTL_CASH_DESK.stackZ + row * 0.22);
    scene.add(m);
    INTL_CASH_DESK.meshes.push(m);
  }
  INTL_CASH_DESK.labelSprite = createLabelSprite(`✈️ $${Math.floor(INTL_CASH_DESK.amount)}`, '#f59e0b');
  INTL_CASH_DESK.labelSprite.scale.set(1.55, 0.36, 1);
  INTL_CASH_DESK.labelSprite.position.set(INTL_CASH_DESK.x + 0.12, 2.05 + Math.min(0.45, Math.floor(bundles / 4) * 0.085), INTL_CASH_DESK.z + 0.25);
  scene.add(INTL_CASH_DESK.labelSprite);
}

function depositIntlCash(amount) {
  if (amount <= 0) return;
  recordOperatingRevenue(amount);
  if (state.intlClerkUnlocked || (IS_DEBUG_MODE && debugConfig.autoCollectCash)) {
    state.cash += amount;
    if (state.cash > state.peakCash) state.peakCash = state.cash;
    if (state.intlClerkUnlocked) intlClerkAnimTimer = Math.max(intlClerkAnimTimer, 0.35);
    return;
  }
  INTL_CASH_DESK.amount += amount;
  syncIntlCashDeskVisuals();
}

function createCargoPlaneMesh(tier) {
  const g = new THREE.Group();
  const pSkin = typeof SKIN_CATALOG !== 'undefined' && SKIN_CATALOG.plane && typeof skinState !== 'undefined'
    ? SKIN_CATALOG.plane[skinState.equipped.plane || 0]
    : null;
  const accents = ['#ef4444', '#f59e0b', '#0284c7', '#eab308'];
  const accentCol = (pSkin && pSkin.accent) || accents[Math.min(3, tier)];
  const bodyCol = (pSkin && pSkin.body) || '#f8fafc';
  const glassCol = (pSkin && pSkin.glass) || '#38bdf8';
  const bodyMat = getMat(bodyCol, { roughness: pSkin?.roughness ?? 0.25, metalness: pSkin?.metalness ?? 0.15 });
  const accentMat = getMat(accentCol, { roughness: 0.28, metalness: 0.22 });
  const darkMat = getMat('#1e293b', { roughness: 0.4, metalness: 0.3 });
  const glassMat = getMat(glassCol, { roughness: 0.12, metalness: 0.25 });
  const scale = 0.85 + tier * 0.14;
  const fuseLen = 2.6 + tier * 0.45;
  const wingSpan = 3.2 + tier * 0.65;

  // Fuselage body
  const fuse = new THREE.Mesh(new THREE.BoxGeometry(0.76 * scale, 0.72 * scale, fuseLen), bodyMat);
  fuse.position.set(0, 0.78, 0.15);
  fuse.castShadow = true;
  // Livery side stripe
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.79 * scale, 0.14 * scale, fuseLen * 0.88), accentMat);
  stripe.position.set(0, 0.78, 0.15);
  // Aerodynamic nose cone
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.62 * scale, 0.56 * scale, 0.55), accentMat);
  nose.position.set(0, 0.74, 0.15 + fuseLen / 2 + 0.22);
  nose.castShadow = true;
  // Cockpit windshield
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.64 * scale, 0.24 * scale, 0.42), glassMat);
  cockpit.position.set(0, 0.96 + (tier === 3 ? 0.16 : 0), 0.15 + fuseLen / 2 - 0.15);
  // Jumbo 747 upper-deck hump
  if (tier === 3) {
    const hump = new THREE.Mesh(new THREE.BoxGeometry(0.66 * scale, 0.34 * scale, 1.15), bodyMat);
    hump.position.set(0, 1.18, 0.15 + fuseLen / 2 - 0.55);
    hump.castShadow = true;
    g.add(hump);
  }

  // Main wings
  const wing = new THREE.Mesh(new THREE.BoxGeometry(wingSpan, 0.1, 0.85 + tier * 0.1), bodyMat);
  wing.position.set(0, tier === 0 ? 1.1 : 0.72, 0.28);
  wing.castShadow = true;
  const wingTipL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.45), new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ef4444', emissiveIntensity: 0.9 }));
  wingTipL.position.set(-wingSpan / 2, tier === 0 ? 1.12 : 0.76, 0.22);
  const wingTipR = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.45), new THREE.MeshStandardMaterial({ color: '#22c55e', emissive: '#22c55e', emissiveIntensity: 0.9 }));
  wingTipR.position.set(wingSpan / 2, tier === 0 ? 1.12 : 0.76, 0.22);

  // Tail fin & horizontal stabilizers
  const tailZ = 0.15 - fuseLen / 2 + 0.2;
  const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.92 + tier * 0.18, 0.68), accentMat);
  tailFin.position.set(0, 1.28 + tier * 0.1, tailZ);
  tailFin.castShadow = true;
  const tailWing = new THREE.Mesh(new THREE.BoxGeometry(wingSpan * 0.42, 0.08, 0.42), bodyMat);
  tailWing.position.set(0, 1.05, tailZ);

  // Landing gear wheels
  [[-0.45, 0.25], [0.45, 0.25], [0, 0.15 + fuseLen / 2 - 0.1]].forEach(([wx, wz]) => {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.35, 0.08), darkMat);
    strut.position.set(wx, 0.34, wz);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.12, 10), darkMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(wx, 0.15, wz);
    g.add(strut, wheel);
  });

  // Propellers (tier 0..1) OR Under-wing Turbofan Jet Engines (tier 2..3)
  const propellers = [];
  if (tier === 0) {
    const prop = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.08, 0.06), darkMat);
    prop.position.set(0, 0.74, 0.15 + fuseLen / 2 + 0.54);
    g.add(prop);
    propellers.push(prop);
  } else if (tier === 1) {
    [-0.95, 0.95].forEach((ex) => {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.6, 10), darkMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(ex, 0.68, 0.52);
      const prop = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.07, 0.05), accentMat);
      prop.position.set(ex, 0.68, 0.86);
      g.add(pod, prop);
      propellers.push(prop);
    });
  } else {
    const engineXs = tier === 3 ? [-1.55, -0.88, 0.88, 1.55] : [-1.05, 1.05];
    engineXs.forEach((ex) => {
      const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.72, 12), darkMat);
      jet.rotation.x = Math.PI / 2;
      jet.position.set(ex, 0.54, 0.45);
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.12, 12), accentMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(ex, 0.54, 0.78);
      g.add(jet, ring);
    });
  }

  // Visible Open Air-Cargo Deck at rear of fuselage where loaded boxes stack!
  const cargoGroup = new THREE.Group();
  cargoGroup.position.set(0, 1.15, -0.35);
  g.add(fuse, stripe, nose, cockpit, wing, wingTipL, wingTipR, tailFin, tailWing, cargoGroup);
  g.userData = { cargoGroup, propellers };
  scene.add(g);
  return g;
}

function addIntlCourierSlot(homeX, homeZ) {
  const c = { homeX, homeZ, tier: 0, boxes: [], state: 'waiting', idle: 0, path: [], mesh: createCargoPlaneMesh(0), isIntl: true, upgradePad: null };
  c.mesh.position.set(homeX, 0, homeZ);
  intlCouriers.push(c);
  // Air-Cargo Aircraft upgrade pads (Prop Plane -> Turboprop -> Cargo Jet -> Jumbo 747!)
  const pad = createUpgradePad({
    x: homeX + 1.75, z: 2.35, cost: Math.round(VEHICLE_TIERS[c.tier].upgradeCost * INTL_VEHICLE_COST_MULT), color: '#f59e0b',
    label: `GATE LV.${c.tier + 2} ${AIRPLANE_SHORT_NAMES[c.tier + 1]}`, repeatable: true, compact: true,
    getUpkeep: () => Math.max(0, Math.round(((VEHICLE_UPKEEP[c.tier + 1] || 0) - (VEHICLE_UPKEEP[c.tier] || 0)) * 2.2)),
    onBuy: (p) => {
      if (c.tier >= VEHICLE_TIERS.length - 1) {
        removePad(p);
        c.upgradePad = null;
        return;
      }
      c.tier++;
      const pos = c.mesh.position.clone();
      const rot = c.mesh.rotation.y;
      scene.remove(c.mesh);
      c.mesh = createCargoPlaneMesh(c.tier);
      c.mesh.position.copy(pos);
      c.mesh.rotation.y = rot;
      syncCourierCargo(c);
      spawnBurst(p.x, 1.4, p.z, '#fde047', 20);
      spawnFloatingText(new THREE.Vector3(p.x, 1.9, p.z), `✈️ ${AIRPLANE_SHORT_NAMES[c.tier]}!`, '#fbbf24');
      playFanfare();
      if (c.tier >= VEHICLE_TIERS.length - 1) {
        removePad(p);
        c.upgradePad = null;
      } else {
        p.cost = Math.round(VEHICLE_TIERS[c.tier].upgradeCost * INTL_VEHICLE_COST_MULT);
        p.label = `GATE LV.${c.tier + 2} ${AIRPLANE_SHORT_NAMES[c.tier + 1]}`;
        refreshPadLabel(p);
      }
    },
  });
  c.upgradePad = pad;
  return c;
}

function buildInternationalShop() {
  if (state.intlUnlocked) return;
  state.intlUnlocked = true;
  bounds.maxX = 52.2;

  const intlGroup = new THREE.Group();
  const minX = 25.5, maxX = 53.5, minZ = -13.5, maxZ = 5.4;
  const w = maxX - minX, d = maxZ - minZ;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;

  // Airport Apron, Taxiway & Active Runway outside the 3-Gate Air-Cargo Terminal!
  const tarmacMat = getMat('#1e293b', { roughness: 0.82 });
  const runwayMesh = new THREE.Mesh(new THREE.PlaneGeometry(50, 12.5), tarmacMat);
  runwayMesh.rotation.x = -Math.PI / 2;
  runwayMesh.position.set(46, 0.006, 11.4);
  runwayMesh.receiveShadow = true;
  const intlGrassExt = new THREE.Mesh(new THREE.PlaneGeometry(54, 46), getMat('#4ade80', { roughness: 0.9 }));
  intlGrassExt.rotation.x = -Math.PI / 2;
  intlGrassExt.position.set(48, -0.02, -4);
  intlGrassExt.receiveShadow = true;
  intlGroup.add(intlGrassExt, runwayMesh);

  // White dashed Airport Runway centerline & threshold stripes
  const rwWhite = getMat('#f8fafc', { roughness: 0.6 });
  const taxiYellow = getMat('#facc15', { roughness: 0.55 });
  const rwLightMat = new THREE.MeshStandardMaterial({ color: '#38bdf8', emissive: '#0ea5e9', emissiveIntensity: 1.4 });
  for (let rx = 27; rx <= 66; rx += 3.6) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.24), rwWhite);
    dash.rotation.x = -Math.PI / 2;
    dash.position.set(rx, 0.015, 11.8);
    intlGroup.add(dash);
    if (rx % 7.2 < 3.6) {
      const edgeL = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), rwLightMat);
      edgeL.position.set(rx, 0.09, 8.6);
      const edgeR = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), rwLightMat);
      edgeR.position.set(rx, 0.09, 15.0);
      intlGroup.add(edgeL, edgeR);
    }
  }
  // Yellow Taxiway Lead-In Lines guiding aircraft straight into Gate 1, Gate 2, Gate 3 (6.5u wide spacing!)
  const INTL_GATE_XS = [36.5, 43.0, 49.5];
  INTL_GATE_XS.forEach((gx) => {
    const leadLine = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 6.4), taxiYellow);
    leadLine.rotation.x = -Math.PI / 2;
    leadLine.position.set(gx, 0.016, 7.6);
    const stopBar = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.22), taxiYellow);
    stopBar.rotation.x = -Math.PI / 2;
    stopBar.position.set(gx, 0.017, 5.2);
    intlGroup.add(leadLine, stopBar);
  });

  // Air Traffic Control (ATC) Tower on the East Apron Corner (x = 52.0, z = -11.8)
  const atcGroup = new THREE.Group();
  const atcShaft = new THREE.Mesh(new THREE.BoxGeometry(1.6, 5.4, 1.6), wallWhiteMat);
  atcShaft.position.y = 2.7;
  atcShaft.castShadow = true;
  const atcCollar = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.35, 2.1), getMat('#0f172a', { roughness: 0.35 }));
  atcCollar.position.y = 5.4;
  const atcCab = new THREE.Mesh(
    new THREE.CylinderGeometry(1.55, 1.15, 1.25, 8),
    new THREE.MeshStandardMaterial({ color: '#38bdf8', roughness: 0.12, metalness: 0.3, transparent: true, opacity: 0.85 })
  );
  atcCab.position.y = 6.18;
  const atcRoof = new THREE.Mesh(new THREE.CylinderGeometry(1.72, 1.65, 0.28, 8), getMat('#0f172a', { roughness: 0.35 }));
  atcRoof.position.y = 6.92;
  const atcBeacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 10, 8),
    new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#dc2626', emissiveIntensity: 1.8 })
  );
  atcBeacon.position.y = 7.25;
  intlRadarMesh = new THREE.Group();
  const radarBar = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.24, 0.14), getMat('#f59e0b', { roughness: 0.3 }));
  intlRadarMesh.add(radarBar);
  intlRadarMesh.position.set(0, 7.55, 0);
  atcGroup.add(atcShaft, atcCollar, atcCab, atcRoof, atcBeacon, intlRadarMesh);
  atcGroup.position.set(52.0, 0, -11.8);
  intlGroup.add(atcGroup);

  // Connecting walkway bridge between Domestic (x=22) and Adjacent Intl Plot (x=25.5)
  const bridge = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 4.2), getMat('#e2e8f0', { roughness: 0.6 }));
  bridge.rotation.x = -Math.PI / 2;
  bridge.position.set(23.8, 0.02, 0.0);
  intlGroup.add(bridge);

  // Studded clean grey LEGO interior floor for 3-Gate International terminal
  const fTex = createStudTextures('#94a3b8', '#adbac9', 28, 18);
  const fMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshLambertMaterial({ map: fTex.map })
  );
  fMesh.rotation.x = -Math.PI / 2;
  fMesh.position.set(cx, 0, cz);
  fMesh.receiveShadow = true;
  intlGroup.add(fMesh);

  // VIP International Waiting Lounge — Plush Red Carpet + Gold Trim + 3 bench rows (12 seats!)
  const vipFloor = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 6.4), getMat('#991b1b', { roughness: 0.88 }));
  vipFloor.rotation.x = -Math.PI / 2;
  vipFloor.position.set(29.6, 0.02, -9.8);
  vipFloor.receiveShadow = true;
  const vipCarpetInner = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 5.8), getMat('#dc2626', { roughness: 0.9 }));
  vipCarpetInner.rotation.x = -Math.PI / 2;
  vipCarpetInner.position.set(29.6, 0.024, -9.8);
  vipCarpetInner.receiveShadow = true;
  const vipBenchMat = getMat('#f59e0b', { roughness: 0.45 });
  [-12.1, -10.1, -8.1].forEach((bz) => {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.34, 0.56), vipBenchMat);
    bench.position.set(29.6, 0.17, bz);
    bench.castShadow = true;
    intlGroup.add(bench);
  });
  intlGroup.add(vipFloor, vipCarpetInner);

  // Digital Air-Cargo Weighing Scale in front of Intl Reception Counter (just like Domestic!)
  const iScaleGrp = new THREE.Group();
  const iScaleBase = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.14, 0.92), getMat('#334155', { roughness: 0.4 }));
  iScaleBase.position.y = 0.07;
  iScaleBase.castShadow = true;
  const iScalePad = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.06, 0.8), getMat('#e2e8f0', { roughness: 0.25, metalness: 0.55 }));
  iScalePad.position.y = 0.17;
  const iScalePole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.92, 10), getMat('#64748b', { roughness: 0.35, metalness: 0.5 }));
  iScalePole.position.set(0, 0.54, -0.34);
  const iScaleHead = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.3, 0.14), getMat('#1e293b', { roughness: 0.35 }));
  iScaleHead.position.set(0, 1.02, -0.34);
  const iScaleScreenCanvas = document.createElement('canvas');
  iScaleScreenCanvas.width = 256;
  iScaleScreenCanvas.height = 96;
  const iScaleScreenTex = new THREE.CanvasTexture(iScaleScreenCanvas);
  iScaleScreenTex.colorSpace = THREE.SRGBColorSpace;
  const iScaleScreenMat = new THREE.MeshBasicMaterial({ map: iScaleScreenTex });
  const iScaleScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.22), iScaleScreenMat);
  iScaleScreen.position.set(0, 1.02, -0.265);
  const iScaleMatZone = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1.25), new THREE.MeshBasicMaterial({ color: '#f59e0b', transparent: true, opacity: 0.22 }));
  iScaleMatZone.rotation.x = -Math.PI / 2;
  iScaleMatZone.position.y = 0.025;
  const iScaleParcelGrp = new THREE.Group();
  iScaleParcelGrp.position.set(0, 0.38, 0);
  iScaleGrp.add(iScaleBase, iScalePad, iScalePole, iScaleHead, iScaleScreen, iScaleMatZone, iScaleParcelGrp);
  iScaleGrp.position.set(INTL_WEIGH_SCALE.x, 0, INTL_WEIGH_SCALE.z);
  intlGroup.add(iScaleGrp);
  INTL_WEIGH_SCALE.ready = true;
  INTL_WEIGH_SCALE.canvas = iScaleScreenCanvas;
  INTL_WEIGH_SCALE.tex = iScaleScreenTex;
  INTL_WEIGH_SCALE.parcelGroup = iScaleParcelGrp;
  updateIntlScaleDisplay('⚖️ 0.0 kg', '#fde047');

  // Concrete apron
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(w + 2, 2.4), getMat('#cbd5e1', { roughness: 0.72 }));
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(cx, 0.005, maxZ);
  intlGroup.add(apron);

  // Distinct Gold-Trimmed White LEGO Walls for the International Cargo Terminal!
  const goldTrimMat = getMat('#f59e0b', { roughness: 0.28, metalness: 0.15 });
  function addGoldLegoWall(x, z, ww, h, dd, studsX = true) {
    const g = new THREE.Group();
    const main = new THREE.Mesh(new THREE.BoxGeometry(ww, h, dd), wallWhiteMat);
    main.position.y = h / 2;
    main.castShadow = true;
    main.receiveShadow = true;
    const top = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.04, 0.24, dd + 0.04), goldTrimMat);
    top.position.y = h + 0.12;
    const bot = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.04, 0.26, dd + 0.04), goldTrimMat);
    bot.position.y = 0.13;
    g.add(main, top, bot);
    const len = studsX ? ww : dd;
    const count = Math.floor(len / 0.65);
    if (count > 0) {
      const inst = new THREE.InstancedMesh(wallStudGeo, goldTrimMat, count);
      for (let i = 0; i < count; i++) {
        const off = -len / 2 + 0.35 + i * 0.65;
        _studDummy.position.set(studsX ? off : 0, h + 0.27, studsX ? 0 : off);
        _studDummy.rotation.set(0, 0, 0);
        _studDummy.scale.set(1, 1, 1);
        _studDummy.updateMatrix();
        inst.setMatrixAt(i, _studDummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      g.add(inst);
    }
    g.position.set(x, 0, z);
    intlGroup.add(g);
  }

  addGoldLegoWall(cx, minZ - 0.1, w + 0.4, 2.7, 0.5, true);
  addGoldLegoWall(maxX + 0.1, cz, 0.5, 2.5, d, false);
  // Left wall with open passage to Domestic shop at z = 0
  addGoldLegoWall(minX - 0.1, -7.9, 0.5, 2.5, 11.2, false);
  addGoldLegoWall(minX - 0.1, 3.6, 0.5, 2.5, 3.6, false);
  // Front wall with Intl Entrance (x = 27.8) and 4 Intl Docks (x = 36.5, 40.5, 46.5, 52.5)
  addGoldLegoWall(32.0, maxZ, 5.2, 2.1, 0.45, true);

  // Stylish Intl Entrance Portal (gold-accent canopy, glass sidelights, LED strip & layered threshold mat)
  const iFrameMat = getMat('#1e293b', { roughness: 0.35, metalness: 0.35 });
  const iGlassMat = new THREE.MeshStandardMaterial({
    color: '#bae6fd', roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.34,
  });
  const iLedMat = new THREE.MeshStandardMaterial({
    color: '#fde047', emissive: '#f59e0b', emissiveIntensity: 1.15,
  });
  const iEntBeam = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.54, 0.48), wallWhiteMat);
  iEntBeam.position.set(27.8, 2.06, maxZ);
  const iEntTrim = new THREE.Mesh(new THREE.BoxGeometry(3.46, 0.16, 0.52), goldTrimMat);
  iEntTrim.position.set(27.8, 2.4, maxZ);
  const iCanopy = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.12, 0.95), iFrameMat);
  iCanopy.position.set(27.8, 2.34, maxZ + 0.46);
  iCanopy.castShadow = true;
  const iCanopyLip = new THREE.Mesh(new THREE.BoxGeometry(3.64, 0.06, 0.08), goldTrimMat);
  iCanopyLip.position.set(27.8, 2.34, maxZ + 0.94);
  const iCanopyLed = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.04, 0.06), iLedMat);
  iCanopyLed.position.set(27.8, 2.26, maxZ + 0.62);
  [-1.48, 1.48].forEach((ox) => {
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.24, 2.34, 0.52), iFrameMat);
    jamb.position.set(27.8 + ox, 1.17, maxZ);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.0, 0.54), goldTrimMat);
    stripe.position.set(27.8 + ox * 0.92, 1.05, maxZ);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.85, 0.06), iGlassMat);
    glass.position.set(27.8 + ox * 0.8, 1.0, maxZ);
    intlGroup.add(jamb, stripe, glass);
  });
  const entSign = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 0.44),
    new THREE.MeshBasicMaterial({ map: createDockSignTexture('✈️ AIR CARGO') })
  );
  entSign.position.set(27.8, 2.06, maxZ + 0.25);
  const entMatOuter = new THREE.Mesh(new THREE.PlaneGeometry(2.65, 1.35), getMat('#1e293b', { roughness: 0.85 }));
  entMatOuter.rotation.x = -Math.PI / 2;
  entMatOuter.position.set(27.8, 0.022, maxZ + 0.08);
  const entMat = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 0.98), getMat('#f59e0b', { roughness: 0.7 }));
  entMat.rotation.x = -Math.PI / 2;
  entMat.position.set(27.8, 0.026, maxZ + 0.08);
  intlGroup.add(iEntBeam, iEntTrim, iCanopy, iCanopyLip, iCanopyLed, entSign, entMatOuter, entMat);

  // Stylish Overhead GATE 1..3 Air-Cargo Portals (rain canopy, metallic shutter slats, dark jambs & status lamps)
  const dockSpanW = 19.5;
  const dockSpanX = 43.75;
  const header = new THREE.Mesh(new THREE.BoxGeometry(dockSpanW, 0.52, 0.45), wallWhiteMat);
  header.position.set(dockSpanX, 2.48, maxZ);
  const headerTop = new THREE.Mesh(new THREE.BoxGeometry(dockSpanW + 0.04, 0.2, 0.49), goldTrimMat);
  headerTop.position.set(dockSpanX, 2.82, maxZ);
  const iDockCanopy = new THREE.Mesh(new THREE.BoxGeometry(dockSpanW + 0.2, 0.12, 0.85), iFrameMat);
  iDockCanopy.position.set(dockSpanX, 2.74, maxZ + 0.42);
  iDockCanopy.castShadow = true;
  const iDockCanopyLip = new THREE.Mesh(new THREE.BoxGeometry(dockSpanW + 0.24, 0.06, 0.08), goldTrimMat);
  iDockCanopyLip.position.set(dockSpanX, 2.74, maxZ + 0.85);
  intlGroup.add(header, headerTop, iDockCanopy, iDockCanopyLip);

  const iShutterMat = getMat('#cbd5e1', { roughness: 0.32, metalness: 0.45 });
  const iLampMat = new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 1.2 });
  INTL_GATE_XS.forEach((dx, idx) => {
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.42),
      new THREE.MeshBasicMaterial({ map: createDockSignTexture(`GATE ${idx + 1}`) })
    );
    sign.position.set(dx, 2.48, maxZ + 0.24);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), iLampMat);
    lamp.position.set(dx + 0.94, 2.48, maxZ + 0.25);
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(3.18, 0.16, 0.52), iFrameMat);
    lintel.position.set(dx, 2.22, maxZ);
    intlGroup.add(sign, lamp, lintel);
    for (let s = 0; s < 3; s++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.08, 0.08), iShutterMat);
      slat.position.set(dx, 2.08 - s * 0.1, maxZ);
      intlGroup.add(slat);
    }
    [-1.45, 1.45].forEach((ox) => {
      const b = new THREE.Mesh(bollardGeo, bollardMat);
      b.position.set(dx + ox, 0.36, maxZ + 0.35);
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.22, 0.5), iFrameMat);
      jamb.position.set(dx + (ox > 0 ? 1.52 : -1.52), 1.11, maxZ);
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.52, 0.12), iFrameMat);
      bumper.position.set(dx + (ox > 0 ? 1.56 : -1.56), 0.45, maxZ + 0.26);
      intlGroup.add(b, jamb, bumper);
    });
  });

  // Clean rack-free International walls!

  // On-Counter Gold-Accented Cash Register mounted directly on Intl Drop Counter
  const intlReg = new THREE.Group();
  const iRegBody = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.28, 0.46), getMat('#334155', { roughness: 0.4 }));
  iRegBody.position.set(0, 1.06, 0);
  iRegBody.castShadow = true;
  const iRegDrawer = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.49), goldTrimMat);
  iRegDrawer.position.set(0, 0.965, 0.01);
  const iRegScreen = new THREE.Mesh(
    new THREE.BoxGeometry(0.38, 0.16, 0.06),
    new THREE.MeshStandardMaterial({ color: '#fde047', emissive: '#f59e0b', emissiveIntensity: 0.95 })
  );
  iRegScreen.position.set(0, 1.28, -0.14);
  intlReg.add(iRegBody, iRegDrawer, iRegScreen);
  intlReg.position.set(INTL_CASH_DESK.x, 0, INTL_CASH_DESK.z);
  intlGroup.add(intlReg);

  scene.add(intlGroup);

  // Starter International Stations (clean conveyor-free floor for spacious Pallet + Forklift operations!)
  intlDropCounter = createStation(30.5, -3.0, 2.8, 1.6, '#0284c7', 3, 10, true);
  intlDropCounter.boxOffsetX = 0.45;
  // Glowing reception mat behind the Intl Drop Counter (player OR Intl Clerk accepts cargo here!)
  const intlRecMatMat = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#0284c7',
    emissiveIntensity: 0.45,
    roughness: 0.25,
  });
  const intlRecMat = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.045, 1.15), intlRecMatMat);
  intlRecMat.position.set(INTL_RECEPTION_ZONE.x, 0.025, INTL_RECEPTION_ZONE.z);
  intlRecMat.receiveShadow = true;
  intlGroup.add(intlRecMat);
  INTL_RECEPTION_ZONE.matMaterial = intlRecMatMat;

  // Starter Air-Cargo Gate 1 (Plane at z = 5.4) + 3 Spacious Pallet Bays (z = -5.0) + Forklift 1 (z = -1.6)!
  addIntlCourierSlot(36.5, 5.4);
  createIntlPalletZone(36.5, -5.0, 0);
  createIntlPalletZone(43.0, -5.0, 1);
  createIntlPalletZone(49.5, -5.0, 2);
  spawnIntlForklift(36.5, -1.6, 0);

  // Premium Air-Freight International Clerk (also upgrades Intl Counter Capacity & Scale Speed!)
  createUpgradePad({
    x: 30.5, z: -5.6, cost: INTL_CLERK_UPGRADE_COSTS[0], color: '#38bdf8', label: 'INTL CLERK', repeatable: true,
    getUpkeep: () => (!state.intlClerkUnlocked ? 130 : 65),
    onBuy: (pad) => {
      if (!state.intlClerkUnlocked) {
        state.intlClerkUnlocked = true;
        state.intlClerkLevel = 1;
        state.intlDeskLevel = 1;
        intlDropCounter.max += 4;
        intlClerkNPC = createCharacter('#0f172a', '#1e3a8a', '#facc15');
        intlClerkNPC.position.set(intlDropCounter.x, 0, intlDropCounter.z - 1.3);
        intlClerkNPC.rotation.y = 0;
        if (skinStateReady) applyCharSkinToMesh(intlClerkNPC, SKIN_CATALOG.worker[skinState.equipped.worker]);
        // Immediately sweep any cash stacked on the Intl counter register!
        if (INTL_CASH_DESK.amount > 0) {
          state.cash += Math.floor(INTL_CASH_DESK.amount);
          INTL_CASH_DESK.amount = 0;
          syncIntlCashDeskVisuals();
        }
        pad.cost = INTL_CLERK_UPGRADE_COSTS[1];
        pad.label = 'INTL CLERK LV.2';
        refreshPadLabel(pad);
        spawnBurst(pad.x, 1.2, pad.z, '#38bdf8', 22);
        spawnFloatingText(new THREE.Vector3(pad.x, 1.9, pad.z), `✈️ CUSTOMS CLERK LV.1! (CAP ${intlDropCounter.max})`, '#38bdf8');
        playFanfare();
      } else {
        state.intlClerkLevel = Math.min(INTL_CLERK_MAX_LV, state.intlClerkLevel + 1);
        state.intlDeskLevel = state.intlClerkLevel;
        intlDropCounter.max += 4;
        spawnBurst(pad.x, 1.2, pad.z, '#38bdf8', 24);
        spawnFloatingText(
          new THREE.Vector3(pad.x, 1.9, pad.z),
          `✈️ INTL CLERK LV.${state.intlClerkLevel}! (CAP ${intlDropCounter.max} • +$${getIntlClerkTip()} TIP)`,
          '#38bdf8'
        );
        playFanfare();
        if (state.intlClerkLevel >= INTL_CLERK_MAX_LV) {
          removePad(pad);
        } else {
          pad.cost = INTL_CLERK_UPGRADE_COSTS[state.intlClerkLevel];
          pad.label = `INTL CLERK LV.${state.intlClerkLevel + 1}`;
          refreshPadLabel(pad);
        }
      }
    },
  });

  // Intl Helpers (load parcels from counter directly onto wooden Pallets for the Forklifts!)
  createUpgradePad({
    x: 32.5, z: -7.6, cost: 5000, color: '#06b6d4', label: 'INTL HELPER',
    getUpkeep: () => 105 + (state.staffLevel - 1) * 38,
    onBuy: (pad) => {
      state.intlHelperUnlocked = true;
      intlHelperNPC = createCharacter('#0284c7', '#1e293b', '#facc15');
      intlHelperNPC.position.set(pad.x, 0, pad.z);
      intlHelperNPC.userData.carry = [];
      intlHelperNPC.userData.state = 'collect';
      intlHelperNPC.userData.timer = 0;
      if (skinStateReady) applyCharSkinToMesh(intlHelperNPC, SKIN_CATALOG.worker[skinState.equipped.worker]);
      if (staffUpgradePad && staffUpgradePad.active) refreshPadLabel(staffUpgradePad);
      spawnBurst(pad.x, 1.2, pad.z, '#38bdf8', 20);
      spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), '✈️ INTL HELPER HIRED!', '#38bdf8');
      playFanfare();
      // Unlock 2nd International Helper right on the same Intl Helper spot!
      createUpgradePad({
        x: 32.5, z: -7.6, cost: 8500, color: '#06b6d4', label: 'INTL HELPER 2',
        getUpkeep: () => 105 + (state.staffLevel - 1) * 38,
        onBuy: (p2) => {
          state.intlHelper2Unlocked = true;
          intlHelper2NPC = createCharacter('#0ea5e9', '#1e293b', '#fde047');
          intlHelper2NPC.position.set(p2.x, 0, p2.z);
          intlHelper2NPC.userData.carry = [];
          intlHelper2NPC.userData.state = 'collect';
          intlHelper2NPC.userData.timer = 0;
          if (skinStateReady) applyCharSkinToMesh(intlHelper2NPC, SKIN_CATALOG.worker[skinState.equipped.worker]);
          if (staffUpgradePad && staffUpgradePad.active) refreshPadLabel(staffUpgradePad);
          spawnBurst(p2.x, 1.2, p2.z, '#38bdf8', 22);
          spawnFloatingText(new THREE.Vector3(p2.x, 1.8, p2.z), '✈️ INTL HELPER 2 HIRED!', '#38bdf8');
          playFanfare();
        },
      });
    },
  });

  createUpgradePad({
    x: 43.0, z: 2.35, cost: 4800, color: '#22c55e', label: 'AIR GATE 2', upkeep: Math.round(VEHICLE_UPKEEP[0] * 2.2),
    onBuy: (pad) => {
      addIntlCourierSlot(43.0, 5.4);
      spawnIntlForklift(43.0, -1.6, 1);
      spawnBurst(pad.x, 1.2, pad.z, '#4ade80', 20);
      spawnFloatingText(new THREE.Vector3(pad.x, 1.8, pad.z), '✈️ AIR GATE 2 + FORKLIFT!', '#4ade80');
      playFanfare();
    },
  });

  createUpgradePad({
    x: 49.5, z: 2.35, cost: 9500, color: '#22c55e', label: 'AIR GATE 3', upkeep: Math.round(VEHICLE_UPKEEP[0] * 2.2),
    onBuy: (p3) => {
      addIntlCourierSlot(49.5, 5.4);
      spawnIntlForklift(49.5, -1.6, 2);
      spawnBurst(p3.x, 1.2, p3.z, '#fde047', 24);
      spawnFloatingText(new THREE.Vector3(p3.x, 1.8, p3.z), '✈️ AIR GATE 3 + FORKLIFT!', '#fde047');
      playFanfare();
    },
  });

  createUpgradePad({
    x: 39.8, z: -8.8, cost: 11000, color: '#22c55e', label: 'INTL AUTO-LOAD', upkeep: 240,
    visibleWhen: () => intlCouriers.length >= 2 || state.intlHelperUnlocked,
    onBuy: (pad) => {
      state.intlAutoLoaderUnlocked = true;
      spawnBurst(pad.x, 1.2, pad.z, '#4ade80', 26);
      spawnFloatingText(new THREE.Vector3(pad.x, 2.0, pad.z), '✈️ INTL AUTO-LOADERS ACTIVE!', '#4ade80');
      playFanfare();
    },
  });

  // Open connecting archway on Domestic East Wall & switch player smoothly into International Cargo Terminal!
  rebuildWarehouseShell(false);
  switchToShop('intl');
  spawnBurst(34.5, 2.0, -1.0, '#facc15', 34);
  spawnFloatingText(new THREE.Vector3(34.5, 2.5, -1.0), '✈️ INTL CARGO LAUNCHED!', '#fde047');
  playFanfare();
}

function switchToShop(shop) {
  state.activeShop = shop;
  if (shop === 'intl' && state.intlUnlocked) {
    player.position.set(33.5, 0, 1.0);
    if (tabDomesticBtn) tabDomesticBtn.classList.remove('active');
    if (tabIntlBtn) tabIntlBtn.classList.add('active');
  } else {
    player.position.set(4.0, 0, -1.0);
    if (tabDomesticBtn) tabDomesticBtn.classList.add('active');
    if (tabIntlBtn) tabIntlBtn.classList.remove('active');
  }
}

function updateIntlScaleDisplay(text, color = '#fde047') {
  if (!INTL_WEIGH_SCALE.canvas) return;
  const ctx = INTL_WEIGH_SCALE.canvas.getContext('2d');
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 96);
  ctx.fillStyle = color;
  ctx.font = '900 40px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);
  INTL_WEIGH_SCALE.tex.needsUpdate = true;
}

function setIntlScaleParcelVisual(type) {
  if (!INTL_WEIGH_SCALE.parcelGroup) return;
  while (INTL_WEIGH_SCALE.parcelGroup.children.length > 0) {
    INTL_WEIGH_SCALE.parcelGroup.remove(INTL_WEIGH_SCALE.parcelGroup.children[0]);
  }
  if (!type) return;
  const m = createBoxMesh(type);
  m.scale.setScalar(0.9);
  INTL_WEIGH_SCALE.parcelGroup.add(m);
}

function createIntlPalletZone(x, z, dockIdx) {
  const grp = new THREE.Group();
  // Safety yellow floor marking
  const floorMark = new THREE.Mesh(
    new THREE.PlaneGeometry(1.5, 1.35),
    new THREE.MeshBasicMaterial({ color: '#facc15', transparent: true, opacity: 0.25 })
  );
  floorMark.rotation.x = -Math.PI / 2;
  floorMark.position.y = 0.025;
  // Wooden pallet base
  const palletWood = getMat('#b4834e', { roughness: 0.78 });
  const palletBase = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.1, 1.02), palletWood);
  palletBase.position.y = 0.06;
  palletBase.castShadow = true;
  palletBase.receiveShadow = true;
  const cargoGrp = new THREE.Group();
  cargoGrp.position.y = 0.12;
  grp.add(floorMark, palletBase, cargoGrp);
  grp.position.set(x, 0, z);
  scene.add(grp);
  const pz = { x, z, dockIdx, items: [], max: 4, grp, palletBase, cargoGrp, waitTimer: 0 };
  intlPalletZones.push(pz);
  return pz;
}

function syncIntlPallet(pz) {
  while (pz.cargoGrp.children.length > 0) pz.cargoGrp.remove(pz.cargoGrp.children[0]);
  pz.items.forEach((type, idx) => {
    const m = createBoxMesh(type);
    m.scale.setScalar(0.86);
    const col = idx % 2;
    const row = Math.floor(idx / 2) % 2;
    const layer = Math.floor(idx / 4);
    m.position.set((col - 0.5) * 0.44, 0.16 + layer * 0.34, (row - 0.5) * 0.42);
    pz.cargoGrp.add(m);
  });
}

function spawnIntlForklift(homeX, homeZ, idx) {
  const mesh = createForkliftMesh(scene);
  mesh.position.set(homeX, 0, homeZ);
  mesh.rotation.y = Math.PI;
  const fl = {
    idx,
    homeX,
    homeZ,
    mesh,
    phase: 'idle',
    targetPallet: null,
    targetCourier: null,
    carry: [],
    timer: 0,
    forkTargetY: 0.18,
  };
  intlForklifts.push(fl);
  return fl;
}

function syncIntlForkliftCargo(fl) {
  const { carryPallet, cargoGroup } = fl.mesh.userData;
  while (cargoGroup.children.length > 0) cargoGroup.remove(cargoGroup.children[0]);
  carryPallet.visible = fl.carry.length > 0;
  fl.carry.forEach((type, idx) => {
    const m = createBoxMesh(type);
    m.scale.setScalar(0.84);
    const col = idx % 2;
    const layer = Math.floor(idx / 2);
    m.position.set((col - 0.5) * 0.36, layer * 0.32, 0);
    cargoGroup.add(m);
  });
}

function driveForkliftTowards(mesh, tx, tz, spd, dt) {
  const dx = tx - mesh.position.x;
  const dz = tz - mesh.position.z;
  const dist = Math.hypot(dx, dz);
  if (dist > 0.08) {
    const targetRot = Math.atan2(dx, dz);
    mesh.rotation.y = smoothAngleLerp(mesh.rotation.y, targetRot, 7.5 * dt);
  }
  const step = spd * dt;
  if (dist <= step + 0.08) {
    mesh.position.x = tx;
    mesh.position.z = tz;
    return true;
  }
  mesh.position.x += (dx / dist) * step;
  mesh.position.z += (dz / dist) * step;
  return false;
}

function updateIntlForklifts(dt) {
  const flSpd = 3.8 * state.speedMultiplier * (1 + Math.max(0, state.staffLevel - 1) * 0.15);
  intlPalletZones.forEach((pz) => {
    if (pz.items.length > 0) pz.waitTimer += dt;
    else pz.waitTimer = 0;
  });

  intlForklifts.forEach((fl) => {
    const ud = fl.mesh.userData;
    ud.forkCarriage.position.y = THREE.MathUtils.lerp(ud.forkCarriage.position.y, fl.forkTargetY, Math.min(1, 8 * dt));
    if (ud.beaconMat) {
      ud.beaconMat.emissiveIntensity = fl.carry.length > 0 ? 1.1 + Math.sin(elapsed * 12) * 0.7 : 0.45;
    }

    if (fl.phase === 'idle') {
      fl.forkTargetY = 0.18;
      // Prefer own assigned Gate's plane & pallet first so Gate 1, Gate 2, AND Gate 3 all stay active!
      const ownCourier = intlCouriers[fl.idx];
      const ownCourierReady = ownCourier && ownCourier.state === 'waiting' && ownCourier.boxes.length < VEHICLE_TIERS[ownCourier.tier].cap;
      const ownPallet = intlPalletZones[fl.idx];
      const ownPalletFree = ownPallet && ownPallet.items.length >= 1 && !intlForklifts.some((o) => o !== fl && o.targetPallet === ownPallet);

      let courier = ownCourierReady ? ownCourier : intlCouriers.find((c) => c.state === 'waiting' && c.boxes.length < VEHICLE_TIERS[c.tier].cap);
      let pallet = ownPalletFree
        ? ownPallet
        : intlPalletZones.find(
            (pz) => pz.items.length >= 1 && !intlForklifts.some((o) => o !== fl && o.targetPallet === pz)
          );
      if (courier && pallet) {
        fl.targetPallet = pallet;
        fl.targetCourier = courier;
        fl.phase = 'toPallet';
      } else {
        driveForkliftTowards(fl.mesh, fl.homeX, fl.homeZ, flSpd * 0.85, dt);
      }
    } else if (fl.phase === 'toPallet') {
      const pz = fl.targetPallet;
      if (!pz || pz.items.length === 0) {
        fl.targetPallet = null;
        fl.phase = 'idle';
        return;
      }
      fl.forkTargetY = 0.12;
      if (driveForkliftTowards(fl.mesh, pz.x, pz.z + 1.05, flSpd, dt)) {
        fl.phase = 'liftPallet';
        fl.timer = 0.32;
      }
    } else if (fl.phase === 'liftPallet') {
      fl.timer -= dt;
      fl.forkTargetY = 0.58;
      if (fl.timer <= 0) {
        const pz = fl.targetPallet;
        if (pz && pz.items.length > 0) {
          while (pz.items.length > 0 && fl.carry.length < 4) fl.carry.push(pz.items.pop());
          syncIntlPallet(pz);
          syncIntlForkliftCargo(fl);
          playTone(420, 0.08, 'triangle', 0.09);
        }
        fl.targetPallet = null;
        fl.phase = fl.carry.length > 0 ? 'toTruck' : 'idle';
      }
    } else if (fl.phase === 'toTruck') {
      let courier = fl.targetCourier;
      if (!courier || courier.state !== 'waiting' || courier.boxes.length >= VEHICLE_TIERS[courier.tier].cap) {
        courier = intlCouriers.find((c) => c.state === 'waiting' && c.boxes.length < VEHICLE_TIERS[c.tier].cap);
        fl.targetCourier = courier;
      }
      if (!courier) return; // Wait patiently with raised pallet until truck returns
      fl.forkTargetY = 0.72;
      if (driveForkliftTowards(fl.mesh, courier.homeX, courier.homeZ - 2.65, flSpd, dt)) {
        fl.phase = 'unloadTruck';
        fl.timer = 0.35;
      }
    } else if (fl.phase === 'unloadTruck') {
      fl.timer -= dt;
      fl.forkTargetY = 0.32;
      if (fl.timer <= 0) {
        const courier = fl.targetCourier;
        if (courier && courier.state === 'waiting') {
          const cap = VEHICLE_TIERS[courier.tier].cap;
          let loaded = 0;
          while (fl.carry.length > 0 && courier.boxes.length < cap) {
            courier.boxes.push(fl.carry.pop());
            loaded++;
          }
          if (loaded > 0) {
            courier.idle = 0;
            syncCourierCargo(courier);
            syncIntlForkliftCargo(fl);
            spawnBurst(courier.homeX, 1.1, courier.homeZ - 0.5, '#facc15', 10);
            playTone(680, 0.09, 'triangle', 0.1);
          }
        }
        fl.targetCourier = null;
        fl.phase = fl.carry.length > 0 ? 'toTruck' : 'idle';
      }
    }
  });
}

function updateIntlHelperUnit(h, dt) {
  const ud = h.userData;
  const staffSpd = getStaffSpeedMult();
  const cap = getHelperCarryCap();
  const spd = 2.6 * state.speedMultiplier * staffSpd;
  ud.timer += dt;
  if (ud.state === 'collect') {
    const src = intlDropCounter;
    if (moveTowards(h, src.x, src.z + 1.3, spd, dt) && ud.timer >= 0.48 / staffSpd) {
      ud.timer = 0;
      if (src.items.length > 0 && ud.carry.length < cap) {
        ud.carry.push(src.items.pop());
        syncStation(src);
        syncCharacterStack(h, ud.carry);
      }
      if (ud.carry.length >= cap || (src.items.length === 0 && ud.carry.length > 0)) ud.state = 'deliver';
    }
  } else {
    // Workers distribute parcels evenly across all UNLOCKED Air-Gate Pallet Bays (least-loaded first so Gate 3 fills too!)
    let targetPallet = null;
    let bestScore = Infinity;
    intlPalletZones.forEach((pz) => {
      if (pz.dockIdx >= intlCouriers.length) return;
      if (pz.items.length >= pz.max) return;
      const d = Math.hypot(pz.x - h.position.x, pz.z - h.position.z);
      const score = pz.items.length * 25 + d * 0.15;
      if (score < bestScore) {
        bestScore = score;
        targetPallet = pz;
      }
    });
    if (!targetPallet) {
      animateLimbs(h, false);
    } else if (moveTowards(h, targetPallet.x, targetPallet.z - 0.95, spd, dt) && ud.timer >= 0.35 / staffSpd) {
      ud.timer = 0;
      if (ud.carry.length > 0 && targetPallet.items.length < targetPallet.max) {
        targetPallet.items.push(ud.carry.pop());
        syncIntlPallet(targetPallet);
        syncCharacterStack(h, ud.carry);
      }
      if (ud.carry.length === 0) ud.state = 'collect';
    }
  }
}

function updateInternationalShop(dt) {
  // Animate Intl Customs Clerk when active
  if (intlClerkNPC) {
    if (intlClerkAnimTimer > 0) {
      intlClerkAnimTimer = Math.max(0, intlClerkAnimTimer - dt);
      const l = intlClerkNPC.userData.limbs;
      if (l) {
        l.rightArm.rotation.x = -1.2 + Math.sin(elapsed * 22) * 0.45;
        l.leftArm.rotation.x = -0.4;
      }
    } else {
      animateLimbs(intlClerkNPC, false);
    }
  }

  // 1. High-population Air-Cargo Customers synced with Domestic flow + Weighing Scale + Ordered Queue + 12-seat VIP Lounge!
  const activeIntlCount = intlCustomers.filter((c) => c.userData.phase !== 'leaving').length;
  if (activeIntlCount === 0 && intlCustomerTimer > 1.4) intlCustomerTimer = 1.4;
  intlCustomerTimer -= dt;
  if (intlCustomerTimer <= 0) {
    const demand = getDemandMultiplier() * (IS_DEBUG_MODE ? debugConfig.customerSpawnMult : PROD_CONFIG.customerSpawnMult);
    const gateBoost = 1 + (intlCouriers.length - 1) * 0.25;
    const minIntlInterval = state.rushDay ? 0.85 : 1.4;
    intlCustomerTimer = Math.max(minIntlInterval, 5.4 / Math.max(0.55, demand * gateBoost));
    const maxIntlPop = 3 + Math.min(12, Math.max(6, state.waitingCapacity));
    if (activeIntlCount < maxIntlPop) {
      const custColors = ['#0284c7', '#0ea5e9', '#6366f1', '#f59e0b', '#10b981', '#ec4899'];
      const c = createCharacter(custColors[Math.floor(Math.random() * custColors.length)], '#1e293b');
      attachRandomCustomerHat(c);
      c.position.set(27.8, 0, 6.4);
      c.userData.phase = 'entering';
      c.userData.queueSlot = -1;
      c.userData.waitSlot = -1;
      c.userData.weighTimer = 0;
      c.userData.patience =
        (state.customerPatience + (typeof getDecorPatienceBonus === 'function' ? getDecorPatienceBonus() : 0)) *
        getRushDayPatienceMult();
      c.userData.maxPatience = c.userData.patience;
      const expressChance = 0.25 + (state.brandValue / 100) * 0.45;
      const boxCount = intlCouriers.length >= 2 && Math.random() < 0.65 ? 2 : 1;
      c.userData.boxes = Array.from({ length: boxCount }, () => (Math.random() < expressChance ? 'express' : 'normal'));
      c.userData.initialBoxCount = boxCount;
      const wtScale = getLevelWeightScale();
      c.userData.weightKg = Number(
        c.userData.boxes.reduce((s) => s + (2.5 + Math.random() * 4.2) * wtScale, 0).toFixed(1)
      );
      syncCharacterStack(c, c.userData.boxes);
      attachPatienceBar(c);
      intlCustomers.push(c);
    }
  }
  const intlWalk = getCustomerWalkSpeed();
  const playerAtIntlRecPre = Math.hypot(player.position.x - INTL_RECEPTION_ZONE.x, player.position.z - INTL_RECEPTION_ZONE.z) < INTL_RECEPTION_ZONE.radius;
  const intlFrontPre = intlCustomers.find((o) => o.userData.phase === 'atCounter');
  const activelyServingIntlFront = !!(intlFrontPre && (playerAtIntlRecPre || state.intlClerkUnlocked) && intlDropCounter.items.length < intlDropCounter.max);
  const INTL_QUEUE_SPOTS = [
    { x: 30.5, z: -1.55 },
    { x: 30.5, z: -0.35 },
    { x: 30.5, z: 0.85 },
  ];
  const INTL_VIP_SEATS = [
    { x: 27.6, z: -11.8 }, { x: 28.9, z: -11.8 }, { x: 30.3, z: -11.8 }, { x: 31.6, z: -11.8 },
    { x: 27.6, z: -9.8 }, { x: 28.9, z: -9.8 }, { x: 30.3, z: -9.8 }, { x: 31.6, z: -9.8 },
    { x: 27.6, z: -7.8 }, { x: 28.9, z: -7.8 }, { x: 30.3, z: -7.8 }, { x: 31.6, z: -7.8 },
  ];

  // Compact ordered counter queue slots (0 -> 1 -> 2)
  const intlQueueCusts = intlCustomers.filter((o) => o.userData.phase === 'toCounter' || o.userData.phase === 'atCounter');
  intlQueueCusts.forEach((o, qIdx) => {
    o.userData.queueSlot = Math.min(2, qIdx);
  });

  for (let i = intlCustomers.length - 1; i >= 0; i--) {
    const c = intlCustomers[i];
    const ud = c.userData;
    const pb = ud.patienceBar;
    if (pb) pb.grp.lookAt(camera.position);

    if (ud.phase === 'waiting' || ud.phase === 'toScale' || ud.phase === 'toCounter' || ud.phase === 'atCounter') {
      const pauseCheckout = activelyServingIntlFront && c === intlFrontPre;
      if (!pauseCheckout) {
        const rate = ud.phase === 'atCounter' ? 1.05 : 1.25;
        ud.patience -= dt * rate * getClerkPatienceShield() * getRushDayDecayMult();
      }
      const ratio = Math.max(0, ud.patience / ud.maxPatience);
      if (pb) {
        pb.fg.scale.x = Math.max(0.01, ratio);
        pb.fg.position.x = -(1 - ratio) * 0.43;
        pb.fgMat.color.set(ratio > 0.5 ? '#22c55e' : ratio > 0.25 ? '#facc15' : '#ef4444');
      }
      if (ratio > 0.55) setCharacterMood(c, 'happy', 0);
      else if (ratio > 0.28) setCharacterMood(c, 'neutral', ((0.55 - ratio) / 0.27) * 0.45);
      else setCharacterMood(c, 'angry', 0.45 + ((0.28 - ratio) / 0.28) * 0.55);

      if (ud.patience <= 0) {
        if (INTL_WEIGH_SCALE.busyBy === c) {
          INTL_WEIGH_SCALE.busyBy = null;
          setIntlScaleParcelVisual(null);
          updateIntlScaleDisplay('⚖️ 0.0 kg', '#fde047');
        }
        setCharacterSitting(c, false);
        setCharacterMood(c, 'angry', 1);
        if (pb) pb.grp.visible = false;
        ud.waitSlot = -1;
        ud.queueSlot = -1;
        ud.phase = 'leaving';
        state.satisfaction = Math.max(10, state.satisfaction - 8);
        state.happyStreak = 0;
        state.lostCustomers++;
        state.brandValue = Math.max(0, state.brandValue - 3.8);
        checkBrandTierMilestone();
        spawnFloatingText(c.position.clone().add(new THREE.Vector3(0, 2.7, 0)), '💔 ⭐ -', '#f87171');
      }
    }

    const inIntlService = intlCustomers.filter(
      (o) => o.userData.phase === 'toScale' || o.userData.phase === 'weighing' || o.userData.phase === 'toCounter' || o.userData.phase === 'atCounter'
    ).length;
    const walkingToIntlScale = intlCustomers.filter((o) => o.userData.phase === 'toScale').length;
    const intlScaleFree = !INTL_WEIGH_SCALE.busyBy || INTL_WEIGH_SCALE.busyBy.userData.weighTimer <= 0.3;
    const canJoinIntlService = inIntlService < 3 && walkingToIntlScale === 0 && intlScaleFree;

    if (ud.phase === 'entering') {
      if (moveTowards(c, 27.8, 3.8, intlWalk, dt)) {
        if (canJoinIntlService) {
          ud.phase = 'toScale';
        } else {
          const used = new Set(intlCustomers.map((o) => o.userData.waitSlot));
          let seat = 0;
          while (used.has(seat) && seat < INTL_VIP_SEATS.length - 1) seat++;
          ud.waitSlot = seat;
          ud.phase = 'waiting';
        }
      }
    } else if (ud.phase === 'waiting') {
      if (canJoinIntlService) {
        setCharacterSitting(c, false);
        ud.waitSlot = -1;
        ud.phase = 'toScale';
      } else {
        const seatPos = INTL_VIP_SEATS[Math.max(0, Math.min(INTL_VIP_SEATS.length - 1, ud.waitSlot))];
        if (moveTowards(c, seatPos.x, seatPos.z, intlWalk, dt)) {
          c.rotation.y = 0;
          setCharacterSitting(c, true, 0.2);
        }
      }
    } else if (ud.phase === 'toScale') {
      if (moveTowards(c, INTL_WEIGH_SCALE.x, INTL_WEIGH_SCALE.z + 0.95, intlWalk, dt)) {
        if (!INTL_WEIGH_SCALE.busyBy) {
          INTL_WEIGH_SCALE.busyBy = c;
          ud.phase = 'weighing';
          ud.weighTimer = getWeighDuration();
          c.rotation.y = Math.PI;
          animateLimbs(c, false);
          setIntlScaleParcelVisual(ud.boxes[0] || 'express');
          updateIntlScaleDisplay('⚖️ ...', '#38bdf8');
          playTone(620, 0.06, 'sine', 0.06);
        } else {
          animateLimbs(c, false);
        }
      }
    } else if (ud.phase === 'weighing') {
      c.rotation.y = Math.PI;
      animateLimbs(c, false);
      ud.weighTimer -= dt;
      if (ud.weighTimer <= 0) {
        updateIntlScaleDisplay(`⚖️ ${ud.weightKg.toFixed(1)}kg`, '#4ade80');
        setIntlScaleParcelVisual(null);
        INTL_WEIGH_SCALE.busyBy = null;
        ud.queueSlot = Math.min(2, intlQueueCusts.length);
        ud.phase = 'toCounter';
        playTone(880, 0.07, 'triangle', 0.08);
      }
    } else if (ud.phase === 'toCounter') {
      const spot = INTL_QUEUE_SPOTS[Math.max(0, Math.min(2, ud.queueSlot))];
      if (moveTowards(c, spot.x, spot.z, intlWalk, dt)) {
        c.rotation.y = Math.PI;
        animateLimbs(c, false);
        if (ud.queueSlot === 0) {
          ud.phase = 'atCounter';
          ud.acceptTimer = 0;
        }
      }
    } else if (ud.phase === 'atCounter') {
      const spot = INTL_QUEUE_SPOTS[0];
      if (Math.hypot(c.position.x - spot.x, c.position.z - spot.z) > 0.15) {
        moveTowards(c, spot.x, spot.z, intlWalk, dt);
      } else {
        c.rotation.y = Math.PI;
        animateLimbs(c, false);
      }
    } else if (moveTowards(c, 27.8, 6.8, intlWalk * 1.05, dt)) {
      disposeCustomer(c);
      intlCustomers.splice(i, 1);
    }
  }

  // Intl Reception Desk Acceptance: Player OR Intl Customs Clerk accepts waiting cargo!
  const playerAtIntlRec = Math.hypot(player.position.x - INTL_RECEPTION_ZONE.x, player.position.z - INTL_RECEPTION_ZONE.z) < INTL_RECEPTION_ZONE.radius;
  const intlClerkServing = state.intlClerkUnlocked;
  const frontIntlCust = intlCustomers.find((o) => o.userData.phase === 'atCounter');
  if (!INTL_RECEPTION_ZONE.sprite) {
    INTL_RECEPTION_ZONE.sprite = createLabelSprite('✈️ ACCEPT INTL', '#f59e0b');
    INTL_RECEPTION_ZONE.sprite.position.set(INTL_RECEPTION_ZONE.x, 1.95, INTL_RECEPTION_ZONE.z);
    scene.add(INTL_RECEPTION_ZONE.sprite);
  }
  const intlWaitingForPlayer = !!(frontIntlCust && !intlClerkServing && !playerAtIntlRec);
  INTL_RECEPTION_ZONE.sprite.visible = intlWaitingForPlayer;
  if (intlWaitingForPlayer) {
    INTL_RECEPTION_ZONE.sprite.position.y = 1.95 + Math.sin(elapsed * 5.2) * 0.1;
  }
  if (INTL_RECEPTION_ZONE.matMaterial) {
    if (frontIntlCust && (playerAtIntlRec || intlClerkServing)) {
      INTL_RECEPTION_ZONE.matMaterial.color.set('#22c55e');
      INTL_RECEPTION_ZONE.matMaterial.emissive.set('#16a34a');
      INTL_RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.85;
    } else if (intlWaitingForPlayer) {
      INTL_RECEPTION_ZONE.matMaterial.color.set('#f59e0b');
      INTL_RECEPTION_ZONE.matMaterial.emissive.set('#d97706');
      INTL_RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.65 + Math.sin(elapsed * 6.0) * 0.35;
    } else {
      INTL_RECEPTION_ZONE.matMaterial.color.set('#38bdf8');
      INTL_RECEPTION_ZONE.matMaterial.emissive.set('#0284c7');
      INTL_RECEPTION_ZONE.matMaterial.emissiveIntensity = 0.25;
    }
  }
  if (!INTL_RECEPTION_ZONE.progBar) {
    const grp = new THREE.Group();
    const bg = new THREE.Mesh(PATIENCE_BG_GEO, new THREE.MeshBasicMaterial({ color: '#0f172a', side: THREE.DoubleSide }));
    const fgMat = new THREE.MeshBasicMaterial({ color: '#f59e0b', side: THREE.DoubleSide });
    const fg = new THREE.Mesh(PATIENCE_FG_GEO, fgMat);
    fg.position.z = 0.01;
    grp.add(bg, fg);
    grp.position.set(intlDropCounter.x, 2.25, intlDropCounter.z - 0.35);
    grp.visible = false;
    scene.add(grp);
    INTL_RECEPTION_ZONE.progBar = { grp, fg, fgMat };
  }
  const intlAcceptingNow = !!(frontIntlCust && (playerAtIntlRec || intlClerkServing) && intlDropCounter.items.length < intlDropCounter.max);
  INTL_RECEPTION_ZONE.progBar.grp.visible = intlAcceptingNow;
  if (intlAcceptingNow) {
    const acceptDuration = playerAtIntlRec && intlClerkServing ? 0.28 : playerAtIntlRec ? 0.4 : getIntlClerkAcceptDuration() / (state.speedMultiplier > 1 ? 1.35 : 1);
    if (intlClerkServing) intlClerkAnimTimer = Math.max(intlClerkAnimTimer, 0.25);
    frontIntlCust.userData.acceptTimer = (frontIntlCust.userData.acceptTimer || 0) + dt;
    const ratio = Math.min(1, Math.max(0.01, frontIntlCust.userData.acceptTimer / Math.max(0.05, acceptDuration)));
    const ipb = INTL_RECEPTION_ZONE.progBar;
    ipb.grp.lookAt(camera.position);
    ipb.fg.scale.x = ratio;
    ipb.fg.position.x = -(1 - ratio) * 0.43;
    ipb.fgMat.color.set(playerAtIntlRec ? '#22c55e' : '#f59e0b');
    if (frontIntlCust.userData.acceptTimer >= acceptDuration) {
      frontIntlCust.userData.acceptTimer = 0;
      let dropped = 0;
      while (frontIntlCust.userData.boxes.length > 0 && intlDropCounter.items.length < intlDropCounter.max) {
        intlDropCounter.items.push(frontIntlCust.userData.boxes.pop());
        dropped++;
      }
      if (dropped > 0) {
        const pRatio = frontIntlCust.userData.maxPatience > 0 ? Math.max(0, frontIntlCust.userData.patience / frontIntlCust.userData.maxPatience) : 1;
        state.happyStreak = pRatio >= 0.35 ? state.happyStreak + 1 : 0;
        const streakBonusMult = state.happyStreak >= 9 ? 1.25 : state.happyStreak >= 6 ? 1.16 : state.happyStreak >= 3 ? 1.08 : 1.0;
        const airDropFee = Math.round(calcWeightShippingPrice(frontIntlCust.userData.weightKg || 6) * 1.6 * streakBonusMult * (dropped / (frontIntlCust.userData.initialBoxCount || 1))) + dropped * getIntlClerkTip();
        depositIntlCash(airDropFee);
        state.satisfaction = Math.min(100, state.satisfaction + (state.intlClerkUnlocked ? 5 : 3));
        state.brandValue = Math.min(100, state.brandValue + (pRatio >= 0.65 ? 1.6 : 0.8));
        checkBrandTierMilestone();
        if (state.intlClerkUnlocked) intlClerkAnimTimer = 0.65;
        playTone(1040, 0.08, 'triangle', 0.1);
        const streakTag = state.happyStreak >= 3 ? ` 🔥x${state.happyStreak}` : '';
        spawnFloatingText(frontIntlCust.position.clone().add(new THREE.Vector3(0, 2.5, 0)), `😍 ❤️ ⭐${streakTag}`, '#fde047');
        spawnBurst(frontIntlCust.position.x, 2.0, frontIntlCust.position.z, '#fde047', 10);
        spawnFloatingText(
          new THREE.Vector3(INTL_CASH_DESK.x, 1.85, INTL_CASH_DESK.z),
          `✈️ +$${airDropFee}`,
          '#fde047'
        );
      }
      syncStation(intlDropCounter);
      syncCharacterStack(frontIntlCust, frontIntlCust.userData.boxes);
      if (frontIntlCust.userData.boxes.length === 0) {
        if (frontIntlCust.userData.patienceBar) frontIntlCust.userData.patienceBar.grp.visible = false;
        setCharacterMood(frontIntlCust, 'happy', 0);
        frontIntlCust.userData.phase = 'leaving';
      }
    }
  }

  // 2. Intl Customs X-Ray Conveyor (speeds up with Intl Belt Level & 2x Ad Boost!)
  if (state.intlConveyorUnlocked) {
    const iSpdMult = (1 + Math.max(0, state.intlConveyorLevel - 1) * 0.4) * (state.speedMultiplier > 1 ? 1.35 : 1);
    intlBeltSpawnTimer += dt;
    const iDelay = Math.max(0.18, 0.5 / iSpdMult);
    if (intlBeltSpawnTimer >= iDelay && intlDropCounter.items.length > 0 && intlBeltBoxes.every((b) => b.mesh.position.x > 32.55)) {
      intlBeltSpawnTimer = 0;
      const type = intlDropCounter.items.pop();
      syncStation(intlDropCounter);
      const mesh = createBoxMesh(type);
      mesh.position.set(32.0, 0.68, -3.0);
      scene.add(mesh);
      intlBeltBoxes.push({ mesh, type });
    }
    intlBeltBoxes.sort((a, b) => b.mesh.position.x - a.mesh.position.x);
    let lim = 36.8;
    for (const b of intlBeltBoxes) {
      b.mesh.position.x = Math.min(b.mesh.position.x + 2.8 * iSpdMult * dt, lim);
      lim = b.mesh.position.x - 0.45;
    }
    const front = intlBeltBoxes[0];
    if (front && front.mesh.position.x >= 36.79 && intlStaging.items.length < intlStaging.max) {
      scene.remove(front.mesh);
      intlBeltBoxes.shift();
      intlStaging.items.push(front.type);
      syncStation(intlStaging);
    }
  }

  // 3. Intl Helpers AI (stack parcels onto wooden Pallets) & Intl Forklifts (lift Pallets -> load Vehicles!)
  if (intlHelperNPC) updateIntlHelperUnit(intlHelperNPC, dt);
  if (intlHelper2NPC) updateIntlHelperUnit(intlHelper2NPC, dt);
  updateIntlForklifts(dt);

  // 3b. Intl Auto-Loader
  if (state.intlAutoLoaderUnlocked) {
    intlAutoLoaderTimer += dt;
    const iLoaderDelay = 0.85;
    if (intlAutoLoaderTimer >= iLoaderDelay) {
      intlAutoLoaderTimer = 0;
      const src = intlDropCounter;
      if (src.items.length > 0) {
        const target = intlCouriers.find((c) => c.state === 'waiting' && c.boxes.length < VEHICLE_TIERS[c.tier].cap);
        if (target) {
          target.boxes.push(src.items.pop());
          target.idle = 0;
          syncStation(src);
          syncCourierCargo(target);
        }
      }
    }
  }

  // 4. Air-Cargo Planes (Taxi -> Runway Takeoff into Sky -> Glide Landing -> Gate!)
  if (intlRadarMesh) intlRadarMesh.rotation.y += dt * 1.4;
  const customsMult = getIntlBeltMult();
  intlCouriers.forEach((c) => {
    const tier = VEHICLE_TIERS[c.tier];
    // Spin aircraft propellers continuously (faster when taxiing/flying!)
    if (c.mesh.userData && c.mesh.userData.propellers) {
      const pSpd = c.state === 'waiting' ? 6 : 24;
      c.mesh.userData.propellers.forEach((pr) => (pr.rotation.z += dt * pSpd));
    }

    if (c.state === 'waiting') {
      c.mesh.position.y = 0;
      c.mesh.rotation.x = 0;
      if (c.boxes.length >= tier.cap) {
        c.state = 'outbound';
        c.idle = 0;
        c.path = [{ x: c.homeX, z: 11.8 }, { x: 68, z: 11.8 }];
      } else if (c.boxes.length > 0) {
        c.idle += dt;
        const departDelay = tier.autoDepart || COURIER_AUTO_DEPART;
        if (c.idle >= departDelay) {
          c.state = 'outbound';
          c.idle = 0;
          c.path = [{ x: c.homeX, z: 11.8 }, { x: 68, z: 11.8 }];
        }
      }
      return;
    }
    const target = c.path[0];
    const planeSpd = tier.speed * 1.15 * state.speedMultiplier;
    if (moveTowards(c.mesh, target.x, target.z, planeSpd, dt)) c.path.shift();

    // Smooth Takeoff Lift-off & Landing Glide when on the Runway (z > 9.5)
    if (c.state === 'outbound' && c.mesh.position.z > 9.5 && c.mesh.position.x > c.homeX + 3.5) {
      const climb = Math.min(1, (c.mesh.position.x - (c.homeX + 3.5)) / 14);
      c.mesh.position.y = climb * 6.5;
      c.mesh.rotation.x = -climb * 0.22;
    } else if (c.state === 'inbound' && c.mesh.position.z > 9.5 && c.mesh.position.x > c.homeX + 2.0) {
      const alt = Math.max(0, Math.min(1, (c.mesh.position.x - (c.homeX + 2.0)) / 14));
      c.mesh.position.y = alt * 5.5;
      c.mesh.rotation.x = alt * 0.14;
    } else {
      c.mesh.position.y = THREE.MathUtils.lerp(c.mesh.position.y, 0, Math.min(1, dt * 8));
      c.mesh.rotation.x = THREE.MathUtils.lerp(c.mesh.rotation.x, 0, Math.min(1, dt * 8));
    }

    if (c.path.length > 0) return;
    if (c.state === 'outbound') {
      const boxCount = c.boxes.length;
      const earned = Math.round(boxCount * tier.pay * 2.2 * customsMult * getRushDayPayMult());
      state.shippedCount += boxCount;
      if (typeof checkAchievements === 'function') checkAchievements();
      for (let k = 0; k < boxCount; k++) recentShipments.push(elapsed);
      depositIntlCash(earned);
      c.boxes = [];
      syncCourierCargo(c);
      spawnFloatingText(new THREE.Vector3(c.homeX, 2.2, 6.2), `✈️ +$${earned.toLocaleString('en-US')} AIR CARGO`, '#fde047');
      playTone(960, 0.14, 'triangle');
      c.state = 'inbound';
      c.path = [{ x: 68, z: 11.8 }, { x: c.homeX, z: 11.8 }, { x: c.homeX, z: c.homeZ }];
    } else {
      c.mesh.position.y = 0;
      c.mesh.rotation.x = 0;
      c.mesh.rotation.y = 0;
      c.state = 'waiting';
      c.idle = 0;
    }
  });
}

if (tabDomesticBtn) tabDomesticBtn.addEventListener('click', () => switchToShop('domestic'));
if (tabIntlBtn) {
  tabIntlBtn.addEventListener('click', () => {
    endJoystick();
    if (!state.intlUnlocked) {
      if (intlModal) intlModal.style.display = 'flex';
    } else {
      switchToShop('intl');
    }
  });
}
if (btnIntlClose) btnIntlClose.addEventListener('click', () => { if (intlModal) intlModal.style.display = 'none'; });
if (btnBuyIntl) {
  btnBuyIntl.addEventListener('click', () => {
    if (state.intlUnlocked || state.cash < INTL_UNLOCK_COST) return;
    state.cash -= INTL_UNLOCK_COST;
    if (intlModal) intlModal.style.display = 'none';
    state.purchaseLog.push({ type: 'intl_hub' });
    buildInternationalShop();
    CrazySDK.happytime();
    saveEmpireProgress();
    updateHUD();
  });
}

// =====================================================================
// COSTUME & SKIN SHOP (5 Boss, 5 Worker, 5 Vehicle — Cash OR [AD]!)
// =====================================================================
const SKIN_STORAGE_KEY = 'cargo_empire_skins_v2';
const SKIN_CATALOG = {
  boss: [
    { id: 0, name: '👷 Classic Foreman', cost: 0, costume: 'classic', shirt: '#2563eb', pants: '#1e3a8a', hat: '#facc15', desc: 'Royal blue jacket & yellow hard hat' },
    { id: 1, name: '🎩 Gentleman CEO', cost: 400, costume: 'ceo', shirt: '#111827', pants: '#1f2937', hat: '#111827', swatch: ['#111827', '#f8fafc', '#dc2626'], desc: '3D Top Hat, red bowtie, white shirt placket & sunglasses!' },
    { id: 2, name: '👑 Golden King', cost: 1400, costume: 'king', shirt: '#6b21a8', pants: '#4c1d95', hat: '#eab308', metalness: 0.45, roughness: 0.22, swatch: ['#eab308', '#6b21a8', '#dc2626'], desc: '3D spiked Gold Crown with ruby gem, royal cape & pauldrons!' },
    { id: 3, name: '🧑‍🚀 Space Astronaut', cost: 3600, costume: 'astronaut', shirt: '#f8fafc', pants: '#e2e8f0', hat: '#f8fafc', roughness: 0.2, swatch: ['#f8fafc', '#f59e0b', '#38bdf8'], desc: 'Bubble Space Helmet, gold visor & twin-thruster Jetpack!' },
    { id: 4, name: '🤖 Cyber Mech-Bot', cost: 7500, costume: 'robot', shirt: '#64748b', pants: '#334155', hat: '#94a3b8', metalness: 0.72, roughness: 0.22, swatch: ['#94a3b8', '#22d3ee', '#334155'], desc: 'Full 3D Robot! Glowing visor, antenna, arc-core & thrusters!' },
  ],
  worker: [
    { id: 0, name: '🦺 Safety Crew', cost: 0, costume: 'classic', shirt: null, pants: null, hat: null, swatch: ['#f97316', '#22c55e', '#facc15'], desc: 'Classic high-visibility vests & hard hats' },
    { id: 1, name: '👨‍🍳 Master Chefs', cost: 350, costume: 'chef', shirt: '#f8fafc', pants: '#334155', hat: '#f8fafc', swatch: ['#f8fafc', '#ef4444', '#334155'], desc: 'Tall puffy 3D Chef Toque hat, red scarf & buttons!' },
    { id: 2, name: '🥷 Shadow Ninjas', cost: 1200, costume: 'ninja', shirt: '#0f172a', pants: '#1e293b', hat: '#0f172a', swatch: ['#0f172a', '#dc2626', '#cbd5e1'], desc: 'Stealth mask, crimson headband & twin crossed katanas!' },
    { id: 3, name: '🧙‍♂️ Arcane Wizards', cost: 3200, costume: 'wizard', shirt: '#5b21b6', pants: '#3b0764', hat: '#6d28d9', swatch: ['#6d28d9', '#facc15', '#f8fafc'], desc: 'Pointed 3D Wizard Hat, flowing white beard & magic gem!' },
    { id: 4, name: '🤖 Cargo Droid Crew', cost: 6500, costume: 'droid', shirt: '#cbd5e1', pants: '#475569', hat: '#94a3b8', metalness: 0.7, roughness: 0.22, swatch: ['#cbd5e1', '#22d3ee', '#4ade80'], desc: 'Full 3D Delivery Robots with cyclops visor & battery pack!' },
  ],
  vehicle: [
    { id: 0, name: '🏭 Factory Fleet', cost: 0, mod: 'none', body: null, accent: null, glass: null, swatch: ['#ef4444', '#3b82f6', '#8b5cf6'], desc: 'Original factory cargo fleet models' },
    { id: 1, name: '🏎️ Turbo Racing', cost: 500, mod: 'racing', body: '#dc2626', accent: '#f8fafc', glass: '#bae6fd', roughness: 0.2, desc: 'Glossy red + 3D rear spoiler wing & racing stripe!' },
    { id: 2, name: '🌿 Eco Solar Fleet', cost: 1600, mod: 'eco', body: '#10b981', accent: '#047857', glass: '#a7f3d0', metalness: 0.2, desc: 'Metallic emerald + rooftop 3D Solar Panel array!' },
    { id: 3, name: '🚓 Cyber Patrol', cost: 4200, mod: 'cyber', body: '#111827', accent: '#1e293b', glass: '#22d3ee', roughness: 0.22, metalness: 0.35, desc: 'Obsidian armor + red/blue lightbar & cyan side neon!' },
    { id: 4, name: '🚀 Hover-Mech Fleet', cost: 8800, mod: 'hover', body: '#eab308', accent: '#facc15', glass: '#fef08a', roughness: 0.18, metalness: 0.6, desc: '24K gold + plasma hover rings, fusion jets & fin!' },
  ],
  plane: [
    { id: 0, name: '✈️ Classic Air-Cargo', cost: 0, body: null, accent: null, glass: null, swatch: ['#f8fafc', '#0284c7', '#f59e0b'], desc: 'Original white & aviation livery cargo aircraft' },
    { id: 1, name: '🔥 Red Baron Ace', cost: 600, body: '#dc2626', accent: '#facc15', glass: '#bae6fd', roughness: 0.2, metalness: 0.25, swatch: ['#dc2626', '#facc15', '#f8fafc'], desc: 'Glossy crimson fuselage with golden ace stripes!' },
    { id: 2, name: '🦅 Stealth Raptor', cost: 1800, body: '#0f172a', accent: '#22d3ee', glass: '#38bdf8', roughness: 0.25, metalness: 0.45, swatch: ['#0f172a', '#22d3ee', '#334155'], desc: 'Obsidian stealth jet with glowing cyan accents!' },
    { id: 3, name: '🌴 Tropical Express', cost: 4200, body: '#06b6d4', accent: '#f97316', glass: '#fef08a', roughness: 0.22, metalness: 0.18, swatch: ['#06b6d4', '#f97316', '#fde047'], desc: 'Vibrant turquoise & sunset-orange island airliner!' },
    { id: 4, name: '👑 Royal Air-Force Gold', cost: 9500, body: '#eab308', accent: '#1d4ed8', glass: '#fef08a', roughness: 0.16, metalness: 0.68, swatch: ['#eab308', '#1d4ed8', '#fef08a'], desc: '24K metallic gold jumbo fleet with royal sapphire trim!' },
  ],
};

const DECOR_CATALOG = [
  { id: 'sofa', name: '🛋️ Cozy Waiting Sofa', cost: 220, swatch: ['#dc2626', '#ef4444', '#78350f'], patience: 3, sat: 4, pos: [-19.35, 1.0], desc: 'Plush 3-seater brick-style sofa in Waiting Lounge (+3s patience)' },
  { id: 'plants', name: '🪴 Potted Office Plants', cost: 300, swatch: ['#22c55e', '#16a34a', '#b45309'], patience: 1, sat: 5, pos: [-5.5, 4.6], desc: '3 lush potted plants at Entrance, Cash Desk & Lounge (+5% satisfaction)' },
  { id: 'paintings', name: '🖼️ Framed Wall Art', cost: 420, swatch: ['#facc15', '#38bdf8', '#f97316'], patience: 1, sat: 6, pos: [-3.4, -9.7], desc: '2 gold-framed art paintings on back wall (+6% satisfaction)' },
  { id: 'tv', name: '📺 Wall Flatscreen TV', cost: 580, swatch: ['#0f172a', '#38bdf8', '#334155'], patience: 4, sat: 5, pos: [-0.6, -9.7], desc: 'Glowing wall-mounted TV on back wall (+4s patience)' },
  { id: 'coffee', name: '☕ Espresso Coffee Bar', cost: 900, swatch: ['#92400e', '#cbd5e1', '#f59e0b'], patience: 5, sat: 6, tip: 4, pos: [-19.35, -1.9], desc: 'Coffee station in Waiting Lounge (+5s patience & +$4 tip/box)' },
];

let skinState = {
  unlocked: { boss: [0], worker: [0], vehicle: [0], plane: [0] },
  equipped: { boss: 0, worker: 0, vehicle: 0, plane: 0 },
  decor: [], // array of unlocked decor IDs ('sofa', 'tv', 'paintings', 'plants', 'coffee')
};
let activeSkinTab = 'boss';

function loadSkins() {
  try {
    const raw = CrazySDK.storage.getItem(SKIN_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      ['boss', 'worker', 'vehicle', 'plane'].forEach((cat) => {
        if (Array.isArray(parsed?.unlocked?.[cat])) skinState.unlocked[cat] = parsed.unlocked[cat];
        if (typeof parsed?.equipped?.[cat] === 'number') {
          skinState.equipped[cat] = Math.max(0, Math.min(SKIN_CATALOG[cat].length - 1, parsed.equipped[cat]));
        }
      });
      if (Array.isArray(parsed?.decor)) skinState.decor = parsed.decor;
    }
  } catch {}
  skinStateReady = true;
}
function saveSkins() {
  try {
    CrazySDK.storage.setItem(SKIN_STORAGE_KEY, JSON.stringify(skinState));
  } catch {}
}
loadSkins();

function getDecorPatienceBonus() {
  if (!skinStateReady) return 0;
  return DECOR_CATALOG.reduce((sum, d) => sum + (skinState.decor.includes(d.id) ? d.patience || 0 : 0), 0);
}

function getDecorTipBonus() {
  if (!skinStateReady) return 0;
  return DECOR_CATALOG.reduce((sum, d) => sum + (skinState.decor.includes(d.id) ? d.tip || 0 : 0), 0);
}

// 3D LEGO Shop Decor Builder
const decorGroup = new THREE.Group();
scene.add(decorGroup);

function createArtCanvasTexture(variant = 0) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 96;
  const ctx = c.getContext('2d');
  if (variant === 0) {
    // Sunset horizon painting
    const g = ctx.createLinearGradient(0, 0, 0, 96);
    g.addColorStop(0, '#f97316');
    g.addColorStop(0.55, '#fde047');
    g.addColorStop(1, '#0284c7');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 96);
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(64, 48, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1e3a8a';
    ctx.fillRect(0, 62, 128, 34);
  } else {
    // Modern geometric cargo painting
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(0, 0, 128, 96);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(14, 24, 42, 48);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(52, 36, 46, 36);
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.arc(96, 28, 16, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTvScreenTexture() {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 96;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 160, 96);
  g.addColorStop(0, '#0284c7');
  g.addColorStop(1, '#38bdf8');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 160, 96);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(12, 14, 136, 20);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 13px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('CARGO NEWS LIVE', 80, 29);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(16, 44, 56, 36);
  ctx.fillStyle = '#4ade80';
  ctx.fillRect(82, 54, 14, 26);
  ctx.fillRect(102, 46, 14, 34);
  ctx.fillRect(122, 38, 14, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function rebuildShopDecor() {
  while (decorGroup.children.length > 0) decorGroup.remove(decorGroup.children[0]);

  // 1. Cozy Waiting Sofa (Crimson plush LEGO 3-seater against West wall in Waiting Area)
  if (skinState.decor.includes('sofa')) {
    const sofa = new THREE.Group();
    const fabric = getMat('#dc2626', { roughness: 0.55 });
    const cushion = getMat('#ef4444', { roughness: 0.5 });
    const wood = getMat('#78350f', { roughness: 0.65 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.34, 2.55), fabric);
    base.position.y = 0.24;
    base.castShadow = true;
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.68, 2.55), fabric);
    back.position.set(-0.34, 0.62, 0);
    back.castShadow = true;
    [-1.18, 1.18].forEach((az) => {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.48, 0.24), fabric);
      arm.position.set(0, 0.42, az);
      arm.castShadow = true;
      sofa.add(arm);
    });
    [-0.7, 0, 0.7].forEach((cz) => {
      const cush = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.16, 0.68), cushion);
      cush.position.set(0.1, 0.46, cz);
      sofa.add(cush);
    });
    const feet = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.1, 2.4), wood);
    feet.position.y = 0.05;
    sofa.add(base, back, feet);
    sofa.position.set(-19.35, 0, 1.0);
    decorGroup.add(sofa);
  }

  // 2. Wall Flatscreen TV (Mounted cleanly on North back wall facing camera so CARGO NEWS LIVE is 100% visible!)
  if (skinState.decor.includes('tv')) {
    const tv = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.15, 0.14), getMat('#0f172a', { roughness: 0.35 }));
    frame.castShadow = true;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(1.92, 0.98),
      new THREE.MeshBasicMaterial({ map: createTvScreenTexture() })
    );
    screen.position.z = 0.08;
    tv.add(frame, screen);
    tv.position.set(-0.6, 1.78, state.northExpanded ? -16.72 : -9.72);
    decorGroup.add(tv);
  }

  // 3. Framed Wall Art Paintings (2 gold-framed paintings mounted cleanly on North back wall facing camera!)
  if (skinState.decor.includes('paintings')) {
    const goldFrame = getMat('#eab308', { roughness: 0.3, metalness: 0.35 });
    const wallZ = state.northExpanded ? -16.75 : -9.75;
    // Painting 1 (Sunset Horizon)
    const p1 = new THREE.Group();
    const f1 = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 0.12), goldFrame);
    const a1 = new THREE.Mesh(
      new THREE.PlaneGeometry(1.58, 1.0),
      new THREE.MeshBasicMaterial({ map: createArtCanvasTexture(0) })
    );
    a1.position.z = 0.07;
    p1.add(f1, a1);
    p1.position.set(-3.4, 1.72, wallZ);
    decorGroup.add(p1);

    // Painting 2 (Modern Cargo Art)
    const p2 = new THREE.Group();
    const f2 = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 0.12), goldFrame);
    const a2 = new THREE.Mesh(
      new THREE.PlaneGeometry(1.58, 1.0),
      new THREE.MeshBasicMaterial({ map: createArtCanvasTexture(1) })
    );
    a2.position.z = 0.07;
    p2.add(f2, a2);
    p2.position.set(1.9, 1.72, wallZ);
    decorGroup.add(p2);
  }

  // 4. Potted Office Plants (3 LEGO terracotta potted plants!)
  if (skinState.decor.includes('plants')) {
    const potMat = getMat('#b45309', { roughness: 0.65 });
    const leafMat = getMat('#22c55e', { roughness: 0.4 });
    const darkLeaf = getMat('#15803d', { roughness: 0.45 });
    [[-5.5, 4.65], [-5.9, 4.65], [-19.2, -8.5]].forEach(([px, pz]) => {
      const pl = new THREE.Group();
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.2, 0.46, 10), potMat);
      pot.position.y = 0.23;
      pot.castShadow = true;
      const b1 = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), leafMat);
      b1.position.set(0, 0.65, 0);
      b1.castShadow = true;
      const b2 = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), darkLeaf);
      b2.position.set(0.15, 0.85, 0.1);
      const b3 = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), leafMat);
      b3.position.set(-0.14, 0.88, -0.08);
      pl.add(pot, b1, b2, b3);
      pl.position.set(px, 0, pz);
      decorGroup.add(pl);
    });
  }

  // 5. Espresso Coffee Bar (Wood & Stainless LEGO coffee station beside Waiting Area!)
  if (skinState.decor.includes('coffee')) {
    const bar = new THREE.Group();
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 1.35), getMat('#78350f', { roughness: 0.6 }));
    cab.position.y = 0.425;
    cab.castShadow = true;
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.1, 1.42), getMat('#f8fafc', { roughness: 0.3 }));
    top.position.y = 0.9;
    const mach = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.56), getMat('#334155', { roughness: 0.3, metalness: 0.45 }));
    mach.position.set(-0.1, 1.2, -0.25);
    mach.castShadow = true;
    const accent = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.12, 0.58), getMat('#f59e0b', { roughness: 0.25 }));
    accent.position.set(-0.1, 1.42, -0.25);
    // Tiny white coffee cups
    [0.25, 0.48].forEach((cz) => {
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.06, 0.14, 8), getMat('#ffffff', { roughness: 0.3 }));
      cup.position.set(0.12, 1.02, cz);
      bar.add(cup);
    });
    bar.add(cab, top, mach, accent);
    bar.position.set(-19.35, 0, -1.9);
    decorGroup.add(bar);
  }
}

function getActiveVehicleSkin() {
  if (!skinStateReady) return null;
  const id = skinState.equipped.vehicle || 0;
  return SKIN_CATALOG.vehicle[id] || null;
}

function applyCharSkinToMesh(charGroup, skin) {
  if (!charGroup || !charGroup.userData?.parts) return;
  const p = charGroup.userData.parts;
  const base = charGroup.userData.baseColors;
  const cg = charGroup.userData.costumeGroup;
  const costume = skin?.costume || 'classic';

  // Clear any previous 3D costume attachments
  if (cg) {
    while (cg.children.length > 0) cg.remove(cg.children[0]);
  }

  // Restore base human visibility & LEGO yellow hands
  if (p.head) p.head.visible = true;
  if (p.stud) p.stud.visible = true;
  if (p.lEye) p.lEye.visible = true;
  if (p.rEye) p.rEye.visible = true;
  const defaultHandMat = getMat('#facc15', { roughness: 0.3 });
  if (p.lhMesh) p.lhMesh.material = defaultHandMat;
  if (p.rhMesh) p.rhMesh.material = defaultHandMat;
  if (p.dome) p.dome.visible = costume === 'classic';
  if (p.brim) p.brim.visible = costume === 'classic';

  const sCol = skin?.shirt || base.shirtColor;
  const pCol = skin?.pants || base.pantsColor;
  const hCol = skin?.hat || base.hatColor;
  const opts = { roughness: skin?.roughness ?? 0.35, metalness: skin?.metalness ?? 0.05 };
  const sMat = getMat(sCol, opts);
  const pMat = getMat(pCol, { roughness: 0.42, metalness: skin?.metalness ? skin.metalness * 0.6 : 0.05 });
  p.torso.material = sMat;
  p.laMesh.material = sMat;
  p.raMesh.material = sMat;
  p.leftLeg.material = pMat;
  p.rightLeg.material = pMat;
  if (p.dome && p.brim && hCol) {
    const hMat = getMat(hCol, { roughness: skin?.roughness ?? 0.3, metalness: skin?.metalness ?? 0.08 });
    p.dome.material = hMat;
    p.brim.material = hMat;
  }

  if (!cg || costume === 'classic') return;

  const whiteMat = getMat('#f8fafc', { roughness: 0.32 });
  const darkMat = getMat('#0f172a', { roughness: 0.35, metalness: 0.25 });
  const goldMat = getMat('#eab308', { roughness: 0.18, metalness: 0.68 });
  const redMat = getMat('#dc2626', { roughness: 0.35 });
  const metalMat = getMat('#94a3b8', { roughness: 0.22, metalness: 0.78 });
  const modMats = getVehicleModMats();
  const cyanGlow = modMats.cyanNeon;
  const greenGlow = modMats.leafGlow;

  if (costume === 'ceo') {
    // Tuxedo shirt front, red bowtie, tall Top Hat with gold band, sleek shades
    const placket = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.56, 0.05), whiteMat);
    placket.position.set(0, 0.96, 0.19);
    const bow = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.1, 0.07), redMat);
    bow.position.set(0, 1.2, 0.21);
    const shades = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.1), darkMat);
    shades.position.set(0, 1.58, 0.24);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 16), darkMat);
    brim.position.set(0, 1.78, 0);
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.26, 0.48, 16), darkMat);
    crown.position.set(0, 2.04, 0);
    crown.castShadow = true;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.275, 0.275, 0.08, 16), goldMat);
    band.position.set(0, 1.86, 0);
    cg.add(placket, bow, shades, brim, crown, band);
  } else if (costume === 'king') {
    // Spiked 24K Gold Crown with ruby gem, flowing crimson cape, gold shoulder pauldrons
    const baseRing = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.28, 0.18, 12), goldMat);
    baseRing.position.set(0, 1.82, 0);
    cg.add(baseRing);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.24, 6), goldMat);
      spike.position.set(Math.sin(a) * 0.24, 2.0, Math.cos(a) * 0.24);
      cg.add(spike);
    }
    const ruby = new THREE.Mesh(new THREE.OctahedronGeometry(0.08, 0), new THREE.MeshStandardMaterial({ color: '#f87171', emissive: '#dc2626', emissiveIntensity: 1.0 }));
    ruby.position.set(0, 1.84, 0.29);
    const cape = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.05, 0.08), redMat);
    cape.position.set(0, 0.84, -0.24);
    cape.rotation.x = 0.12;
    cape.castShadow = true;
    [-0.44, 0.44].forEach((sx) => {
      const pauldron = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), goldMat);
      pauldron.position.set(sx, 1.24, 0);
      cg.add(pauldron);
    });
    cg.add(ruby, cape);
  } else if (costume === 'astronaut') {
    // Glossy bubble space helmet, reflective gold visor, glowing chest pack, twin jetpack
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 12), whiteMat);
    helmet.position.set(0, 1.56, 0);
    helmet.castShadow = true;
    const visor = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 14, 10, -Math.PI * 0.38, Math.PI * 0.76, Math.PI * 0.22, Math.PI * 0.46),
      getMat('#f59e0b', { roughness: 0.08, metalness: 0.88 })
    );
    visor.position.set(0, 1.56, 0.12);
    visor.rotation.y = Math.PI / 2;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.24, 0.08), whiteMat);
    panel.position.set(0, 0.98, 0.2);
    const btnLight = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.04), cyanGlow);
    btnLight.position.set(0, 1.02, 0.24);
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.28), whiteMat);
    pack.position.set(0, 0.96, -0.32);
    pack.castShadow = true;
    [-0.16, 0.16].forEach((tx) => {
      const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 0.22, 8), cyanGlow);
      jet.position.set(tx, 0.56, -0.32);
      cg.add(jet);
    });
    cg.add(helmet, visor, panel, btnLight, pack);
  } else if (costume === 'robot') {
    // Full 3D Cyber Mech-Bot! Replaces human head & hands completely
    if (p.head) p.head.visible = false;
    if (p.stud) p.stud.visible = false;
    if (p.lEye) p.lEye.visible = false;
    if (p.rEye) p.rEye.visible = false;
    if (p.lhMesh) p.lhMesh.material = metalMat;
    if (p.rhMesh) p.rhMesh.material = metalMat;

    const rHead = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.5, 0.54), metalMat);
    rHead.position.set(0, 1.58, 0);
    rHead.castShadow = true;
    const visorBar = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.08), darkMat);
    visorBar.position.set(0, 1.6, 0.26);
    const eyeStrip = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 0.04), cyanGlow);
    eyeStrip.position.set(0, 1.6, 0.3);
    const antPole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.34, 8), darkMat);
    antPole.position.set(0, 1.98, 0);
    const antOrb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), cyanGlow);
    antOrb.position.set(0, 2.16, 0);
    [-0.34, 0.34].forEach((ex) => {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10), darkMat);
      bolt.rotation.z = Math.PI / 2;
      bolt.position.set(ex, 1.58, 0);
      const pauldron = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.44), metalMat);
      pauldron.position.set(ex * 1.4, 1.24, 0);
      cg.add(bolt, pauldron);
    });
    const arcRing = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.06, 14), cyanGlow);
    arcRing.rotation.x = Math.PI / 2;
    arcRing.position.set(0, 0.98, 0.21);
    const backPack = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.64, 0.28), darkMat);
    backPack.position.set(0, 0.96, -0.32);
    backPack.castShadow = true;
    [-0.18, 0.18].forEach((tx) => {
      const thruster = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 0.24, 10), cyanGlow);
      thruster.position.set(tx, 0.56, -0.32);
      cg.add(thruster);
    });
    cg.add(rHead, visorBar, eyeStrip, antPole, antOrb, arcRing, backPack);
  } else if (costume === 'chef') {
    // Tall puffy 3D Chef Toque hat, red neck scarf, double-breasted buttons
    const hatBase = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.26, 0.22, 14), whiteMat);
    hatBase.position.set(0, 1.84, 0);
    const puff1 = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), whiteMat);
    puff1.position.set(0, 2.04, 0);
    const puff2 = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), whiteMat);
    puff2.position.set(-0.15, 1.98, 0);
    const puff3 = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), whiteMat);
    puff3.position.set(0.15, 1.98, 0);
    const scarf = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.12, 0.42), redMat);
    scarf.position.set(0, 1.28, 0);
    [[-0.12, 1.05], [0.12, 1.05], [-0.12, 0.85], [0.12, 0.85]].forEach(([bx, by]) => {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), darkMat);
      b.position.set(bx, by, 0.2);
      cg.add(b);
    });
    cg.add(hatBase, puff1, puff2, puff3, scarf);
  } else if (costume === 'ninja') {
    // Mask wrap, crimson headband with trailing ribbons, twin crossed katanas on back
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.22, 0.54), darkMat);
    mask.position.set(0, 1.44, 0.02);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.275, 0.275, 0.11, 16), redMat);
    band.position.set(0, 1.69, 0);
    const rib1 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.04), redMat);
    rib1.position.set(-0.08, 1.56, -0.3);
    rib1.rotation.z = 0.25;
    const rib2 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.36, 0.04), redMat);
    rib2.position.set(0.08, 1.58, -0.3);
    rib2.rotation.z = -0.32;
    [-0.55, 0.55].forEach((rot) => {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.25, 0.06), metalMat);
      blade.position.set(0, 1.12, -0.24);
      blade.rotation.z = rot;
      const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.26, 0.08), redMat);
      hilt.position.set(Math.sin(-rot) * 0.55, 1.12 + Math.cos(rot) * 0.55, -0.24);
      hilt.rotation.z = rot;
      cg.add(blade, hilt);
    });
    cg.add(mask, band, rib1, rib2);
  } else if (costume === 'wizard') {
    // Tall pointed 3D Wizard Hat with gold band, flowing white beard, glowing crystal
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.06, 16), sMat);
    brim.position.set(0, 1.76, 0);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.78, 14), sMat);
    cone.position.set(0, 2.16, 0);
    cone.castShadow = true;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.285, 0.29, 0.08, 14), goldMat);
    band.position.set(0, 1.82, 0);
    const beard = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.48, 10), whiteMat);
    beard.rotation.x = Math.PI;
    beard.position.set(0, 1.24, 0.24);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), cyanGlow);
    gem.position.set(0, 0.98, 0.23);
    cg.add(brim, cone, band, beard, gem);
  } else if (costume === 'droid') {
    // Full 3D Autonomous Cargo Droid Crew! Replaces human head & hands completely
    if (p.head) p.head.visible = false;
    if (p.stud) p.stud.visible = false;
    if (p.lEye) p.lEye.visible = false;
    if (p.rEye) p.rEye.visible = false;
    if (p.lhMesh) p.lhMesh.material = metalMat;
    if (p.rhMesh) p.rhMesh.material = metalMat;

    const dHead = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.44, 16), metalMat);
    dHead.position.set(0, 1.56, 0);
    dHead.castShadow = true;
    const domeTop = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), metalMat);
    domeTop.position.set(0, 1.76, 0);
    const cyclops = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.08), cyanGlow);
    cyclops.position.set(0, 1.6, 0.28);
    [-0.14, 0.14].forEach((ax) => {
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.26, 6), darkMat);
      ant.position.set(ax, 2.08, 0);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), greenGlow);
      tip.position.set(ax, 2.22, 0);
      cg.add(ant, tip);
    });
    const batt = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.54, 0.24), darkMat);
    batt.position.set(0, 0.94, -0.3);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.32, 0.05), greenGlow);
    bar.position.set(0, 0.94, -0.43);
    cg.add(dHead, domeTop, cyclops, batt, bar);
  }
}

function applyAllSkinsLive() {
  // 1. Boss (Player)
  applyCharSkinToMesh(player, SKIN_CATALOG.boss[skinState.equipped.boss]);
  // 2. All Workers (Helpers + Clerks + Intl Crew)
  const wSkin = SKIN_CATALOG.worker[skinState.equipped.worker];
  [helperNPC, clerkNPC, intlClerkNPC, intlHelperNPC, intlHelper2NPC, ...extraHelpers].forEach((w) => {
    if (w) applyCharSkinToMesh(w, wSkin);
  });
  // 3. Domestic Vehicles (Trucks / Vans / Motos / Bikes)
  couriers.forEach((c) => {
    const pos = c.mesh.position.clone();
    const rot = c.mesh.rotation.y;
    scene.remove(c.mesh);
    c.mesh = createVehicleMesh(c.tier);
    c.mesh.position.copy(pos);
    c.mesh.rotation.y = rot;
    syncCourierCargo(c);
  });
  // 4. International Cargo Airplanes (keep as 3D Airplanes with dedicated Airplane Skins!)
  intlCouriers.forEach((c) => {
    const pos = c.mesh.position.clone();
    const rot = c.mesh.rotation.y;
    scene.remove(c.mesh);
    c.mesh = createCargoPlaneMesh(c.tier);
    c.mesh.position.copy(pos);
    c.mesh.rotation.y = rot;
    syncCourierCargo(c);
  });
}

function renderSkinShop() {
  if (!skinListEl) return;
  skinListEl.innerHTML = '';

  // Shop Decor Tab (Sofa, TV, Paintings, Plants, Coffee Bar — Cash OR [AD]!)
  if (activeSkinTab === 'decor') {
    DECOR_CATALOG.forEach((d) => {
      const isOwned = skinState.decor.includes(d.id);
      const row = document.createElement('div');
      row.className = `promo-tier${isOwned ? ' active' : ''}`;
      row.innerHTML = `
        <div style="display:flex; align-items:center; gap:10px;">
          <div class="skin-swatch">
            <span style="background:${d.swatch[0]}"></span>
            <span style="background:${d.swatch[1]}"></span>
            <span style="background:${d.swatch[2]}"></span>
          </div>
          <div>
            <h4>${d.name} ${isOwned ? '<span style="color:#16a34a;">(PLACED)</span>' : ''}</h4>
            <p>${d.desc}</p>
          </div>
        </div>
      `;
      const btns = document.createElement('div');
      btns.className = 'skin-btns';
      if (isOwned) {
        const b = document.createElement('button');
        b.textContent = '✅ Placed';
        b.className = 'equip';
        b.disabled = true;
        btns.appendChild(b);
      } else {
        const unlockDecor = () => {
          if (!skinState.decor.includes(d.id)) skinState.decor.push(d.id);
          state.satisfaction = Math.min(100, state.satisfaction + (d.sat || 4));
          saveSkins();
          if (d.id === 'sofa') rebuildWarehouseShell(false);
          rebuildShopDecor();
          spawnBurst(d.pos[0], 1.2, d.pos[1], '#fde047', 22);
          spawnFloatingText(new THREE.Vector3(d.pos[0], 2.0, d.pos[1]), `${d.name.toUpperCase()}!`, '#86efac');
          playFanfare();
          updateHUD();
          renderSkinShop();
        };
        const buyBtn = document.createElement('button');
        buyBtn.textContent = `💵 $${d.cost}`;
        buyBtn.disabled = state.cash < d.cost;
        buyBtn.addEventListener('click', () => {
          if (state.cash < d.cost) return;
          state.cash -= d.cost;
          unlockDecor();
        });
        const adBtn = document.createElement('button');
        adBtn.textContent = '📺 [AD]';
        adBtn.className = 'ad-unlock cg-ad-only';
        adBtn.disabled = state.adActive;
        adBtn.addEventListener('click', () => showRewardedAd(unlockDecor));
        btns.appendChild(buyBtn);
        btns.appendChild(adBtn);
      }
      row.appendChild(btns);
      skinListEl.appendChild(row);
    });
    return;
  }

  const list = SKIN_CATALOG[activeSkinTab] || [];
  const unlocked = skinState.unlocked[activeSkinTab] || [0];
  const equipped = skinState.equipped[activeSkinTab] || 0;

  list.forEach((sk) => {
    const isOwned = unlocked.includes(sk.id);
    const isEquipped = equipped === sk.id;
    const sw = sk.swatch || [sk.hat || sk.body || '#3b82f6', sk.shirt || sk.accent || '#22c55e', sk.pants || sk.glass || '#1e293b'];
    const row = document.createElement('div');
    row.className = `promo-tier${isEquipped ? ' active' : ''}`;
    row.innerHTML = `
      <div style="display:flex; align-items:center; gap:10px;">
        <div class="skin-swatch">
          <span style="background:${sw[0]}"></span>
          <span style="background:${sw[1]}"></span>
          <span style="background:${sw[2]}"></span>
        </div>
        <div>
          <h4>${sk.name} ${isEquipped ? '<span style="color:#16a34a;">(EQUIPPED)</span>' : ''}</h4>
          <p>${sk.desc}</p>
        </div>
      </div>
    `;

    const btns = document.createElement('div');
    btns.className = 'skin-btns';
    if (isEquipped) {
      const b = document.createElement('button');
      b.textContent = '✅ Active';
      b.className = 'equip';
      b.disabled = true;
      btns.appendChild(b);
    } else if (isOwned) {
      const b = document.createElement('button');
      b.textContent = 'Equip';
      b.className = 'equip';
      b.addEventListener('click', () => {
        skinState.equipped[activeSkinTab] = sk.id;
        saveSkins();
        applyAllSkinsLive();
        playTone(720, 0.12, 'triangle');
        renderSkinShop();
      });
      btns.appendChild(b);
    } else {
      const buyBtn = document.createElement('button');
      buyBtn.textContent = `💵 $${sk.cost}`;
      buyBtn.disabled = state.cash < sk.cost;
      buyBtn.addEventListener('click', () => {
        if (state.cash < sk.cost) return;
        state.cash -= sk.cost;
        if (!unlocked.includes(sk.id)) unlocked.push(sk.id);
        skinState.equipped[activeSkinTab] = sk.id;
        saveSkins();
        applyAllSkinsLive();
        spawnBurst(player.position.x, 1.5, player.position.z, '#fde047', 20);
        playFanfare();
        updateHUD();
        renderSkinShop();
      });
      const adBtn = document.createElement('button');
      adBtn.textContent = '📺 [AD]';
      adBtn.className = 'ad-unlock cg-ad-only';
      adBtn.disabled = state.adActive;
      adBtn.addEventListener('click', () => {
        showRewardedAd(() => {
          if (!unlocked.includes(sk.id)) unlocked.push(sk.id);
          skinState.equipped[activeSkinTab] = sk.id;
          saveSkins();
          applyAllSkinsLive();
          spawnBurst(player.position.x, 1.5, player.position.z, '#c084fc', 22);
          playFanfare();
          updateHUD();
          renderSkinShop();
        });
      });
      btns.appendChild(buyBtn);
      btns.appendChild(adBtn);
    }
    row.appendChild(btns);
    skinListEl.appendChild(row);
  });
}

if (btnSkins) {
  btnSkins.addEventListener('click', () => {
    endJoystick();
    renderSkinShop();
    if (skinModal) skinModal.style.display = 'flex';
  });
}
if (btnSkinClose) {
  btnSkinClose.addEventListener('click', () => {
    if (skinModal) skinModal.style.display = 'none';
  });
}
skinTabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    skinTabBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeSkinTab = btn.dataset.cat;
    renderSkinShop();
  });
});

// Apply any persisted skins & shop decor on startup!
applyAllSkinsLive();
rebuildShopDecor();

// =====================================================================
// SHIPMENT MILESTONE ACHIEVEMENTS (Rewards based on total parcels shipped!)
// =====================================================================
const ACHIEVEMENTS = [
  { id: 'ship_30',   target: 30,   reward: 60,    icon: '📦', title: 'First Dispatch',      desc: 'Ship 30 parcels' },
  { id: 'ship_85',   target: 85,   reward: 150,   icon: '🚲', title: 'Local Courier',       desc: 'Ship 85 parcels' },
  { id: 'ship_180',  target: 180,  reward: 350,   icon: '🛵', title: 'Street Express',      desc: 'Ship 180 parcels' },
  { id: 'ship_350',  target: 350,  reward: 750,   icon: '🚐', title: 'Rising Depot',        desc: 'Ship 350 parcels' },
  { id: 'ship_650',  target: 650,  reward: 1500,  icon: '🏭', title: 'City Hub Master',     desc: 'Ship 650 parcels' },
  { id: 'ship_1100', target: 1100, reward: 3000,  icon: '🚚', title: 'Freight Commander',   desc: 'Ship 1,100 parcels' },
  { id: 'ship_1800', target: 1800, reward: 5500,  icon: '⚡', title: 'Mega Logistics',      desc: 'Ship 1,800 parcels' },
  { id: 'ship_3000', target: 3000, reward: 10000, icon: '🌍', title: 'Global Shipper',      desc: 'Ship 3,000 parcels' },
  { id: 'ship_5000', target: 5000, reward: 19000, icon: '✈️', title: 'Air-Freight Legend',  desc: 'Ship 5,000 parcels' },
  { id: 'ship_8500', target: 8500, reward: 35000, icon: '👑', title: 'Cargo Emperor',       desc: 'Ship 8,500 parcels' },
];

let achToastTimer = null;
function showAchievementToast(ach) {
  if (!achToastEl) return;
  achToastEl.textContent = `🏆 Unlocked: ${ach.icon} ${ach.title} (+$${ach.reward.toLocaleString('en-US')}) — Click to Claim!`;
  achToastEl.style.display = 'block';
  if (achToastTimer) clearTimeout(achToastTimer);
  achToastTimer = setTimeout(() => {
    achToastEl.style.display = 'none';
  }, 4500);
}

function checkAchievements() {
  let unlockedAny = false;
  ACHIEVEMENTS.forEach((ach) => {
    if (state.shippedCount >= ach.target && !state.achievementsUnlocked.includes(ach.id)) {
      state.achievementsUnlocked.push(ach.id);
      unlockedAny = true;
      showAchievementToast(ach);
      playFanfare();
      CrazySDK.happytime();
      spawnBurst(player.position.x, 1.8, player.position.z, '#fde047', 22);
    }
  });
  if (unlockedAny && achModal && achModal.style.display === 'flex') {
    renderAchievementsModal();
  }
}

function claimAchievement(id) {
  const ach = ACHIEVEMENTS.find((a) => a.id === id);
  if (!ach || !state.achievementsUnlocked.includes(id) || state.achievementsClaimed.includes(id)) return;
  state.achievementsClaimed.push(id);
  state.cash += ach.reward;
  spawnBurst(player.position.x, 1.6, player.position.z, '#4ade80', 22);
  spawnFloatingText(
    player.position.clone().add(new THREE.Vector3(0, 2.2, 0)),
    `🏆 +$${ach.reward.toLocaleString('en-US')}!`,
    '#fde047'
  );
  playFanfare();
  updateHUD();
  renderAchievementsModal();
}

function claimAllAchievements() {
  let total = 0;
  ACHIEVEMENTS.forEach((ach) => {
    if (state.achievementsUnlocked.includes(ach.id) && !state.achievementsClaimed.includes(ach.id)) {
      state.achievementsClaimed.push(ach.id);
      total += ach.reward;
    }
  });
  if (total <= 0) return;
  state.cash += total;
  spawnBurst(player.position.x, 1.6, player.position.z, '#fde047', 28);
  spawnFloatingText(
    player.position.clone().add(new THREE.Vector3(0, 2.2, 0)),
    `🏆 +$${total.toLocaleString('en-US')} CLAIMED!`,
    '#fde047'
  );
  playFanfare();
  updateHUD();
  renderAchievementsModal();
}

function renderAchievementsModal() {
  if (!achListEl) return;
  const unclaimedCount = state.achievementsUnlocked.filter((id) => !state.achievementsClaimed.includes(id)).length;
  if (achSummaryEl) {
    achSummaryEl.textContent = `Unlocked: ${state.achievementsUnlocked.length} / ${ACHIEVEMENTS.length} • Shipped: ${state.shippedCount.toLocaleString('en-US')}`;
  }
  if (btnAchClaimAll) {
    btnAchClaimAll.style.display = unclaimedCount > 0 ? 'inline-block' : 'none';
    btnAchClaimAll.textContent = `💰 Claim All (${unclaimedCount})`;
  }
  achListEl.innerHTML = '';
  ACHIEVEMENTS.forEach((ach) => {
    const isUnlocked = state.achievementsUnlocked.includes(ach.id);
    const isClaimed = state.achievementsClaimed.includes(ach.id);
    const pct = Math.min(100, Math.round((state.shippedCount / ach.target) * 100));
    const row = document.createElement('div');
    row.className = `ach-row${isClaimed ? ' claimed' : isUnlocked ? ' unlocked' : ''}`;
    row.innerHTML = `
      <div class="ach-info">
        <h4>${ach.icon} ${ach.title} ${isClaimed ? '<span style="color:#16a34a;">(CLAIMED)</span>' : isUnlocked ? '<span style="color:#d97706;">(READY!)</span>' : ''}</h4>
        <p>${ach.desc} • ${Math.min(state.shippedCount, ach.target).toLocaleString('en-US')} / ${ach.target.toLocaleString('en-US')} (${pct}%)</p>
        <div class="ach-bar"><div class="ach-bar-fill" style="width:${pct}%"></div></div>
      </div>
    `;
    const btn = document.createElement('button');
    btn.className = `ach-claim-btn${isClaimed ? ' claimed' : ''}`;
    if (isClaimed) {
      btn.textContent = '✅ Claimed';
      btn.disabled = true;
    } else if (isUnlocked) {
      btn.textContent = `🎁 +$${ach.reward.toLocaleString('en-US')}`;
      btn.addEventListener('click', () => claimAchievement(ach.id));
    } else {
      btn.textContent = `🔒 $${ach.reward.toLocaleString('en-US')}`;
      btn.disabled = true;
    }
    row.appendChild(btn);
    achListEl.appendChild(row);
  });
}

if (btnAchievements) {
  btnAchievements.addEventListener('click', () => {
    endJoystick();
    renderAchievementsModal();
    if (achModal) achModal.style.display = 'flex';
  });
}
if (btnAchClose) {
  btnAchClose.addEventListener('click', () => {
    if (achModal) achModal.style.display = 'none';
  });
}
if (btnAchClaimAll) {
  btnAchClaimAll.addEventListener('click', claimAllAchievements);
}
if (achToastEl) {
  achToastEl.addEventListener('click', () => {
    achToastEl.style.display = 'none';
    renderAchievementsModal();
    if (achModal) achModal.style.display = 'flex';
  });
}

// =====================================================================
// BUSINESS MARKETING / IN-GAME AD CAMPAIGNS (Spend In-Game Cash to Attract Customers!)
// =====================================================================
function renderPromoModal() {
  if (!promoListEl) return;
  const lv = calcFleetLevel();
  promoListEl.innerHTML = '';
  AD_CAMPAIGNS.slice(1).forEach((camp) => {
    const isActive = state.adTier === camp.id;
    const locked = lv < camp.minLv;
    const div = document.createElement('div');
    div.className = `promo-tier${isActive ? ' active' : ''}`;
    div.innerHTML = `
      <div>
        <h4>📣 ${camp.name} ${isActive ? `<span style="color:#16a34a;">(ACTIVE • ${Math.ceil(state.adTimer)}s)</span>` : ''}</h4>
        <p>+${Math.round(camp.flowBoost * 100)}% Customer Flow • ⏱️ ${camp.duration}s • Fee: $${Math.round(camp.baseFee * BILL_COST_MULT)} + $${Math.round(camp.perCustomerFee * BILL_COST_MULT)}/cust</p>
        <p style="color:${locked ? '#dc2626' : '#64748b'};">${locked ? `🔒 Requires Fleet Lv. ${camp.minLv}` : `Setup Cost: $${camp.setupCost}`}</p>
      </div>
    `;
    const btn = document.createElement('button');
    if (isActive) {
      btn.textContent = '⏹ Stop Ads';
      btn.className = 'stop';
      btn.addEventListener('click', () => {
        state.adTier = 0;
        state.adTimer = 0;
        renderPromoModal();
        updateHUD();
      });
    } else {
      btn.textContent = locked ? `Lv. ${camp.minLv}` : `Start ($${camp.setupCost})`;
      btn.disabled = locked || state.cash < camp.setupCost;
      btn.addEventListener('click', () => {
        if (locked || state.cash < camp.setupCost) return;
        state.cash -= camp.setupCost;
        state.adTier = camp.id;
        state.adTimer = camp.duration;
        playFanfare();
        spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), `📣 ${camp.name.toUpperCase()} (${camp.duration}s)!`, '#38bdf8');
        renderPromoModal();
        updateHUD();
      });
    }
    div.appendChild(btn);
    promoListEl.appendChild(div);
  });
}

if (btnPromo) {
  btnPromo.addEventListener('click', () => {
    endJoystick();
    renderPromoModal();
    if (promoModal) promoModal.style.display = 'flex';
  });
}
if (btnPromoClose) {
  btnPromoClose.addEventListener('click', () => {
    if (promoModal) promoModal.style.display = 'none';
  });
}

// =====================================================================
// LUCKY WHEEL (Progression-Scaled & Weighted In-Game Cash Prizes!)
// =====================================================================
const WHEEL_SLICES = [
  { mult: 0.5, weight: 22, color: '#3b82f6' },
  { mult: 0.8, weight: 20, color: '#22c55e' },
  { mult: 1.5, weight: 14, color: '#f59e0b' },
  { mult: 2.2, weight: 11, color: '#a855f7' },
  { mult: 4.5, weight: 5, color: '#ef4444' },
  { mult: 1.1, weight: 18, color: '#06b6d4' },
  { mult: 3.0, weight: 8, color: '#ec4899' },
  { mult: 8.0, weight: 2, color: '#eab308' },
];
let wheelAngle = 0;
let activeWheelPrizes = [];

function formatShortCash(n) {
  if (n >= 10000) return `$${(n / 1000).toFixed(1)}K`;
  return `$${n.toLocaleString('en-US')}`;
}

function getScaledWheelPrizes() {
  const unit = 45 * getEconomyScale();
  return WHEEL_SLICES.map((s) => {
    const raw = unit * s.mult;
    const step = raw >= 1000 ? 50 : raw >= 200 ? 10 : 5;
    const cash = Math.max(25, Math.round(raw / step) * step);
    return { ...s, cash, label: formatShortCash(cash) };
  });
}

function pickWeightedSliceIndex(list) {
  const total = list.reduce((sum, s) => sum + s.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < list.length; i++) {
    r -= list[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}

function drawLuckyWheel() {
  if (!wheelCanvas) return;
  activeWheelPrizes = getScaledWheelPrizes();
  const ctx = wheelCanvas.getContext('2d');
  const cx = 135, cy = 135, r = 128;
  const slice = (Math.PI * 2) / activeWheelPrizes.length;
  ctx.clearRect(0, 0, 270, 270);
  activeWheelPrizes.forEach((p, i) => {
    const start = i * slice - Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start + slice);
    ctx.closePath();
    ctx.fillStyle = p.color;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(start + slice / 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 16px Segoe UI, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.label, r - 12, 0);
    ctx.restore();
  });
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#1e3a8a';
  ctx.lineWidth = 4;
  ctx.stroke();
}
drawLuckyWheel();

function spinLuckyWheel() {
  if (state.wheelSpinning) return;
  drawLuckyWheel();
  const snapshotPrizes = activeWheelPrizes.slice();
  state.wheelSpinning = true;
  if (wheelResultEl) wheelResultEl.textContent = 'Spinning... 🍀';
  const winIdx = pickWeightedSliceIndex(snapshotPrizes);
  const sliceDeg = 360 / snapshotPrizes.length;
  const targetDeg = 360 - (winIdx * sliceDeg + sliceDeg / 2);
  const spins = 5 * 360;
  wheelAngle = wheelAngle - (wheelAngle % 360) + spins + targetDeg;
  wheelCanvas.style.transform = `rotate(${wheelAngle}deg)`;
  playTone(660, 0.1, 'triangle');

  setTimeout(() => {
    state.wheelSpinning = false;
    const prize = snapshotPrizes[winIdx];
    state.cash += prize.cash;
    if (wheelResultEl) wheelResultEl.textContent = `🎉 You won ${prize.label}!`;
    spawnBurst(player.position.x, 1.5, player.position.z, '#fde047', 24);
    spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), `+${prize.label}!`, '#86efac');
    playFanfare();
    if (prize.mult >= 3.0) CrazySDK.happytime();
    updateHUD();
  }, 4300);
}

if (btnWheel) btnWheel.addEventListener('click', () => {
  endJoystick();
  drawLuckyWheel();
  wheelModal.style.display = 'flex';
});
if (btnWheelClose) btnWheelClose.addEventListener('click', () => {
  if (!state.wheelSpinning) wheelModal.style.display = 'none';
});
if (btnSpinFree) btnSpinFree.addEventListener('click', () => {
  if (state.wheelCooldown > 0 || state.wheelSpinning) return;
  state.wheelCooldown = WHEEL_FREE_COOLDOWN;
  spinLuckyWheel();
});
if (btnSpinAd) btnSpinAd.addEventListener('click', () => {
  if (state.wheelSpinning) return;
  showRewardedAd(() => spinLuckyWheel());
});

// =====================================================================
// INTERACTIVE 3D ONBOARDING TUTORIAL (Persisted in localStorage)
// =====================================================================
const TUTORIAL_STORAGE_KEY = 'cargo_empire_tutorial_v3';
const tutCardEl = document.getElementById('tutorial-card');
const tutBadgeEl = document.getElementById('tut-badge');
const tutTitleEl = document.getElementById('tut-title');
const tutDescEl = document.getElementById('tut-desc');
const tutProgFillEl = document.getElementById('tut-prog-fill');
const btnTutSkip = document.getElementById('btn-tut-skip');

const TUTORIAL_STEPS = [
  {
    id: 'accept',
    title: '📦 Step 1: Accept Customer Cargo',
    desc: 'Move behind the Reception Counter (WASD / Arrow Keys or Drag) to accept your first parcel!',
    getTarget: () => new THREE.Vector3(dropCounter.x, 0, dropCounter.z - 1.35),
    isDone: () => dropCounter.items.length > 0 || state.carry.length > 0 || state.shippedCount > 0,
  },
  {
    id: 'pickup',
    title: '🤲 Step 2: Pick Up the Parcel',
    desc: 'Stand next to the Drop Counter to automatically pick up the parcel onto your back.',
    getTarget: () => new THREE.Vector3(dropCounter.x, 0, dropCounter.z),
    isDone: () => state.carry.length > 0 || state.shippedCount > 0 || couriers.some((c) => c.boxes.length > 0 || c.state !== 'waiting'),
  },
  {
    id: 'load',
    title: '🚲 Step 3: Load onto the Courier',
    desc: 'Walk to Dock 1 to load the parcel onto your Courier. It will deliver and earn cash!',
    getTarget: () => new THREE.Vector3(couriers[0] ? couriers[0].homeX : 2.0, 0, couriers[0] ? couriers[0].homeZ : 3.9),
    isDone: () => state.shippedCount > 0 || couriers.some((c) => c.boxes.length > 0 || c.state !== 'waiting'),
  },
  {
    id: 'cash',
    title: '💵 Step 4: Collect Your Earnings',
    desc: 'Walk over the Cash Desk to pick up the money customers paid for shipping!',
    getTarget: () => new THREE.Vector3(CASH_DESK.x, 0, CASH_DESK.z),
    isDone: () => CASH_DESK.amount === 0 && (state.cash > PROD_CONFIG.startingCash || state.shippedCount > 1),
  },
  {
    id: 'bill_intro',
    title: '🧾 Step 5: Operating Expenses',
    desc: 'Running a cargo shop costs money! Watch the 🧾 Expenses timer at the top: when it hits 0, a bill (rent, fleet, staff, utilities) arrives. Your first bill is coming in a few seconds...',
    getTarget: () => null,
    onActive: () => {
      if (state.pendingBill === 0 && state.billTimer > 12) state.billTimer = 12;
    },
    glow: () => [billTimerEl ? billTimerEl.parentElement : null],
    isDone: () => state.pendingBill > 0,
  },
  {
    id: 'bill_pay',
    title: '💵 Step 6: Pay Your Bill',
    desc: () =>
      CrazySDK.adsAvailable
        ? 'The red banner lists each cost. Tap “Pay Now” to pay it. If you ignore it, it is auto-charged when the countdown ends. Going into debt is risky, so keep cash in reserve! (“Waive [AD]” cancels it by watching an ad.) The timer is paused while you read.'
        : 'The red banner lists each cost. Tap “Pay Now” to pay it. If you ignore it, it is auto-charged when the countdown ends. Going into debt is risky, so keep cash in reserve! The timer is paused while you read.',
    getTarget: () => null,
    glow: () => [billBanner],
    isDone: () => state.pendingBill === 0,
  },
  {
    id: 'bill_tip',
    title: '📈 Step 7: Watch Upkeep & Profit!',
    desc: 'Every upgrade pad shows its price AND its recurring +$/bill cost. Vehicles raise profit per box cheaply, while Staff & Expansions add heavy fixed bills — always keep cash in reserve!',
    getTarget: () => null,
    isDone: () => tutTipTimer > 7,
  },
  {
    id: 'upgrade',
    title: '⚡ Step 8: Make Your First Investment',
    desc: 'Compare the price & +$/bill upkeep on each Upgrade Pad. Tip: Upgrading your Courier to a Motorcycle boosts earnings fast with tiny upkeep!',
    getTarget: () => {
      const visiblePads = pads.filter((p) => p.active && (!p.visibleWhen || p.visibleWhen()));
      if (visiblePads.length === 0) return null;
      visiblePads.sort((a, b) => a.cost - b.cost);
      return new THREE.Vector3(visiblePads[0].x, 0, visiblePads[0].z);
    },
    isDone: () =>
      state.conveyorUnlocked ||
      state.clerkUnlocked ||
      state.helperUnlocked ||
      state.maxCarry > 4 ||
      state.playerSpeedLevel > 1 ||
      state.waitingCapacity > 3 ||
      state.customerPatience > PROD_CONFIG.customerPatience ||
      couriers.some((c) => c.tier > 0) ||
      couriers.length > 1,
  },
];

let tutStepIdx = 0;
let tutTipTimer = 0;
let tutGlowEls = [];
function tutIsHoldingBill() {
  return !tutDone && TUTORIAL_STEPS[tutStepIdx] && TUTORIAL_STEPS[tutStepIdx].id === 'bill_pay';
}
function setTutGlow(els) {
  tutGlowEls.forEach((e) => e && !els.includes(e) && e.classList.remove('tut-glow'));
  els.forEach((e) => e && e.classList.add('tut-glow'));
  tutGlowEls = els;
}
let tutDone = false;
let tutCompleteBannerTimer = 0;

try {
  if (
    CrazySDK.storage.getItem(TUTORIAL_STORAGE_KEY) === 'done' ||
    IS_SELFTEST ||
    (IS_DEBUG_MODE && ACTIVE_CFG.startMaxed)
  ) {
    tutDone = true;
  }
} catch {}

// 3D Guiding Beacon (big bouncing golden arrow + double pulsing floor ring) + properly aimed player pointer + animated floor chevron path!
const tutBeaconGroup = new THREE.Group();
const tutArrowMat = new THREE.MeshStandardMaterial({
  color: '#fde047',
  emissive: '#f59e0b',
  emissiveIntensity: 1.25,
  roughness: 0.18,
});
const tutCone = new THREE.Mesh(new THREE.ConeGeometry(0.44, 0.7, 14), tutArrowMat);
tutCone.rotation.x = Math.PI;
tutCone.position.y = 2.6;
const tutShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.55, 12), tutArrowMat);
tutShaft.position.y = 3.18;
const tutRing = new THREE.Mesh(
  new THREE.TorusGeometry(1.05, 0.08, 8, 32),
  new THREE.MeshBasicMaterial({ color: '#fde047', transparent: true, opacity: 0.85 })
);
tutRing.rotation.x = Math.PI / 2;
tutRing.position.y = 0.09;
tutBeaconGroup.add(tutCone, tutShaft, tutRing);
tutBeaconGroup.visible = false;
scene.add(tutBeaconGroup);

// Player directional 3D arrow wrapped in a group so lookAt() aims the arrow tip straight at the target!
const tutPointer = new THREE.Group();
const ptrHead = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.52, 12), tutArrowMat);
ptrHead.rotation.x = Math.PI / 2;
ptrHead.position.z = 0.22;
const ptrTail = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.34, 10), tutArrowMat);
ptrTail.rotation.x = Math.PI / 2;
ptrTail.position.z = -0.18;
tutPointer.add(ptrHead, ptrTail);
tutPointer.visible = false;
scene.add(tutPointer);

// Animated glowing floor chevron trail leading from player -> target
const tutPathChevrons = [];
const tutChevGeo = new THREE.ConeGeometry(0.22, 0.42, 3);
for (let i = 0; i < 6; i++) {
  const wrap = new THREE.Group();
  const cMesh = new THREE.Mesh(
    tutChevGeo,
    new THREE.MeshBasicMaterial({ color: '#fde047', transparent: true, opacity: 0.85 })
  );
  cMesh.rotation.x = Math.PI / 2;
  cMesh.scale.set(1.15, 0.35, 1);
  wrap.add(cMesh);
  wrap.visible = false;
  scene.add(wrap);
  tutPathChevrons.push({ wrap, mat: cMesh.material });
}

function hideTutorialArrows() {
  tutBeaconGroup.visible = false;
  tutPointer.visible = false;
  tutPathChevrons.forEach((c) => (c.wrap.visible = false));
}

function finishTutorial(celebrate = true) {
  tutDone = true;
  hideTutorialArrows();
  setTutGlow([]);
  try {
    CrazySDK.storage.setItem(TUTORIAL_STORAGE_KEY, 'done');
  } catch {}
  if (celebrate && tutCardEl) {
    tutCompleteBannerTimer = 3.5;
    if (tutBadgeEl) tutBadgeEl.textContent = '✓ DONE';
    if (tutTitleEl) tutTitleEl.textContent = '🎉 Tutorial Complete!';
    if (tutDescEl) tutDescEl.textContent = 'You know the ropes! Hire staff, upgrade your fleet, and watch your expenses.';
    if (tutProgFillEl) tutProgFillEl.style.width = '100%';
    if (btnTutSkip) btnTutSkip.style.display = 'none';
    tutCardEl.style.display = 'flex';
    playFanfare();
  } else if (tutCardEl) {
    tutCardEl.style.display = 'none';
  }
}

let tutTipBanner = null;
function showTutorialTip(badge, title, desc, duration = 9, targetPos = null) {
  if (_isRestoringSave) return;
  tutTipBanner = { badge, title, desc, timer: duration, max: duration, target: targetPos };
}

if (btnTutSkip) {
  btnTutSkip.addEventListener('click', () => {
    if (tutTipBanner) {
      tutTipBanner = null;
      hideTutorialArrows();
      if (tutCardEl) tutCardEl.style.display = 'none';
      return;
    }
    finishTutorial(false);
  });
}

function updateTutorial(dt) {
  if (tutDone) {
    if (tutTipBanner) {
      tutTipBanner.timer -= dt;
      if (tutTipBanner.timer <= 0) {
        tutTipBanner = null;
        hideTutorialArrows();
        if (tutCardEl) tutCardEl.style.display = 'none';
        return;
      }
      if (tutCardEl) {
        tutCardEl.style.display = 'flex';
        if (tutBadgeEl) tutBadgeEl.textContent = tutTipBanner.badge;
        if (tutTitleEl) tutTitleEl.textContent = tutTipBanner.title;
        if (tutDescEl) tutDescEl.textContent = tutTipBanner.desc;
        if (tutProgFillEl) tutProgFillEl.style.width = `${Math.max(0, (tutTipBanner.timer / tutTipBanner.max) * 100)}%`;
        if (btnTutSkip) {
          btnTutSkip.style.display = 'inline-block';
          btnTutSkip.textContent = 'OK';
        }
      }
      if (tutTipBanner.target) {
        tutBeaconGroup.visible = true;
        tutBeaconGroup.position.set(tutTipBanner.target.x, 0, tutTipBanner.target.z);
        const bob = Math.sin(elapsed * 5.2) * 0.24;
        tutCone.position.y = 2.55 + bob;
        tutShaft.position.y = 3.12 + bob;
        const s = 0.92 + Math.sin(elapsed * 4.5) * 0.14;
        tutRing.scale.set(s, s, 1);
      }
      return;
    }
    if (tutCompleteBannerTimer > 0) {
      tutCompleteBannerTimer -= dt;
      if (tutCompleteBannerTimer <= 0 && tutCardEl) tutCardEl.style.display = 'none';
    }
    return;
  }

  while (tutStepIdx < TUTORIAL_STEPS.length && TUTORIAL_STEPS[tutStepIdx].isDone()) {
    tutStepIdx++;
    playTone(880, 0.1, 'triangle', 0.1);
  }

  if (tutStepIdx >= TUTORIAL_STEPS.length) {
    finishTutorial(true);
    return;
  }

  const step = TUTORIAL_STEPS[tutStepIdx];
  if (step.id === 'bill_tip') tutTipTimer += dt;
  if (step.onActive) step.onActive();
  setTutGlow(step.glow ? step.glow() : []);
  if (tutCardEl) {
    tutCardEl.style.display = 'flex';
    if (tutBadgeEl) tutBadgeEl.textContent = `${tutStepIdx + 1} / ${TUTORIAL_STEPS.length}`;
    if (tutTitleEl) tutTitleEl.textContent = step.title;
    if (tutDescEl) tutDescEl.textContent = typeof step.desc === 'function' ? step.desc() : step.desc;
    if (tutProgFillEl) tutProgFillEl.style.width = `${((tutStepIdx + 1) / TUTORIAL_STEPS.length) * 100}%`;
  }

  const target = step.getTarget();
  if (target) {
    tutBeaconGroup.visible = true;
    tutBeaconGroup.position.set(target.x, 0, target.z);
    const bob = Math.sin(elapsed * 5.2) * 0.26;
    tutCone.position.y = 2.55 + bob;
    tutShaft.position.y = 3.12 + bob;
    const s = 0.92 + Math.sin(elapsed * 4.5) * 0.14;
    tutRing.scale.set(s, s, 1);

    const dx = target.x - player.position.x;
    const dz = target.z - player.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.7) {
      tutPointer.visible = true;
      const nx = dx / dist;
      const nz = dz / dist;
      tutPointer.position.set(player.position.x + nx * 1.25, 0.65, player.position.z + nz * 1.25);
      tutPointer.lookAt(target.x, 0.65, target.z);

      // Animated floor chevron trail flowing smoothly from player to target
      const flowOffset = (elapsed * 1.35) % 1;
      tutPathChevrons.forEach((ch, idx) => {
        const t = ((idx + flowOffset) / tutPathChevrons.length);
        const dAlong = t * dist;
        if (dAlong < 1.35 || dAlong > dist - 0.95) {
          ch.wrap.visible = false;
          return;
        }
        ch.wrap.visible = true;
        ch.wrap.position.set(player.position.x + nx * dAlong, 0.12, player.position.z + nz * dAlong);
        ch.wrap.lookAt(target.x, 0.12, target.z);
        ch.mat.opacity = 0.35 + Math.sin(t * Math.PI) * 0.6;
      });
    } else {
      tutPointer.visible = false;
      tutPathChevrons.forEach((c) => (c.wrap.visible = false));
    }
  } else {
    hideTutorialArrows();
  }
}

// =====================================================================
// SOUND TOGGLE, PAUSE MENU & SETTINGS (CrazyGames QA Compliant)
// =====================================================================
const btnSoundToggle = document.getElementById('btn-sound-toggle');
const btnPauseMenu = document.getElementById('btn-pause-menu');
const pauseModal = document.getElementById('pause-modal');
const btnPauseClose = document.getElementById('btn-pause-close');
const btnPauseResume = document.getElementById('btn-pause-resume');
const btnSettingSound = document.getElementById('btn-setting-sound');
const btnSettingGfx = document.getElementById('btn-setting-gfx');
const btnSettingTutorial = document.getElementById('btn-setting-tutorial');
const btnSettingNewRun = document.getElementById('btn-setting-newrun');
const btnSettingReset = document.getElementById('btn-setting-reset');
let resetConfirmArmed = false;
let resetConfirmTimer = null;

function updateSettingsUI() {
  const effectiveMuted = userSettings.muted || CrazySDK.platformMuted;
  if (btnSoundToggle) {
    btnSoundToggle.textContent = effectiveMuted ? '🔇' : '🔊';
    btnSoundToggle.title = CrazySDK.platformMuted
      ? (IS_NATIVE_CAPACITOR ? 'Muted by System' : 'Muted by CrazyGames')
      : effectiveMuted
        ? 'Unmute Sound (M)'
        : 'Mute Sound (M)';
  }
  if (btnSettingSound) {
    btnSettingSound.textContent = CrazySDK.platformMuted
      ? 'MUTED (HOST)'
      : userSettings.muted
        ? 'OFF'
        : 'ON';
    btnSettingSound.classList.toggle('off', effectiveMuted);
  }
  if (btnSettingGfx) {
    btnSettingGfx.textContent = userSettings.lowGfx ? 'Performance' : 'High';
    btnSettingGfx.classList.toggle('off', userSettings.lowGfx);
  }
}

function toggleUserMute() {
  userSettings.muted = !userSettings.muted;
  saveUserSettings();
  syncAudioContextState();
  updateSettingsUI();
  if (!userSettings.muted && !CrazySDK.platformMuted) {
    playTone(660, 0.08, 'triangle', 0.1);
  }
}

function setPaused(paused) {
  if (state.bankrupt || state.adActive) return;
  state.paused = Boolean(paused);
  if (state.paused) {
    clearHeldInputs();
    if (pauseModal) pauseModal.style.display = 'flex';
    updateSettingsUI();
  } else {
    if (pauseModal) pauseModal.style.display = 'none';
    resetConfirmArmed = false;
    if (btnSettingReset) btnSettingReset.textContent = '🗑️ Reset All Saved Data';
  }
  syncAudioContextState();
  syncGameplayState();
}

function togglePauseMenu() {
  setPaused(!state.paused);
}

if (btnSoundToggle) btnSoundToggle.addEventListener('click', toggleUserMute);
if (btnPauseMenu) btnPauseMenu.addEventListener('click', () => setPaused(true));
if (btnPauseClose) btnPauseClose.addEventListener('click', () => setPaused(false));
if (btnPauseResume) btnPauseResume.addEventListener('click', () => setPaused(false));
if (btnSettingSound) btnSettingSound.addEventListener('click', toggleUserMute);
if (btnSettingGfx) {
  btnSettingGfx.addEventListener('click', () => {
    applyGraphicsQuality(!userSettings.lowGfx);
    saveUserSettings();
    updateSettingsUI();
    showSysToast(userSettings.lowGfx ? '⚡ Performance graphics enabled' : '✨ High graphics enabled', 2200);
  });
}
if (btnSettingTutorial) {
  btnSettingTutorial.addEventListener('click', () => {
    tutDone = false;
    tutStepIdx = 0;
    tutTipTimer = 0;
    try { CrazySDK.storage.removeItem(TUTORIAL_STORAGE_KEY); } catch {}
    setPaused(false);
    showSysToast('🧭 Tutorial restarted!', 2200);
  });
}
if (btnSettingNewRun) {
  btnSettingNewRun.addEventListener('click', () => {
    clearActiveRunSave();
    runMeta.runs += 1;
    saveRunMeta(runMeta);
    try { CrazySDK.storage.setItem(TUTORIAL_STORAGE_KEY, 'done'); } catch {}
    CrazySDK.requestMidgameAd(() => location.reload());
  });
}
if (btnSettingReset) {
  btnSettingReset.addEventListener('click', () => {
    if (!resetConfirmArmed) {
      resetConfirmArmed = true;
      btnSettingReset.textContent = '⚠️ Tap again to confirm reset';
      if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
      resetConfirmTimer = setTimeout(() => {
        resetConfirmArmed = false;
        if (btnSettingReset) btnSettingReset.textContent = '🗑️ Reset All Saved Data';
      }, 4000);
      return;
    }
    clearAllSerializedData();
    location.reload();
  });
}

CrazySDK.onPlatformMuteChange(() => {
  syncAudioContextState();
  updateSettingsUI();
});
CrazySDK.onAdsAvailabilityChange((avail) => {
  document.body.classList.toggle('ads-disabled', !avail);
});
updateSettingsUI();

// =====================================================================
// SERIALIZED DEBUG INSPECTOR UI (Strictly Localhost-Only — Hidden in Production)
// =====================================================================
const btnModeToggle = document.getElementById('btn-mode-toggle');
const debugDrawer = document.getElementById('debug-drawer');
const dbgCloseBtn = document.getElementById('dbg-close');
const dbgFieldsEl = document.getElementById('dbg-fields');
const dbgJsonEl = document.getElementById('dbg-json-preview');
const dbgApplyBtn = document.getElementById('dbg-apply');
const dbgCashBtn = document.getElementById('dbg-cash');
const dbgMaxBtn = document.getElementById('dbg-max');
const dbgBillBtn = document.getElementById('dbg-bill');
const dbgResetBtn = document.getElementById('dbg-reset');

if (IS_LOCAL_HOST && (IS_DEBUG_MODE || new URLSearchParams(location.search).has('debug'))) {
  if (btnModeToggle) btnModeToggle.style.display = 'inline-block';
}

function renderSerializedPreview() {
  if (dbgJsonEl) dbgJsonEl.textContent = JSON.stringify(debugConfig, null, 2);
}

function buildDebugInspector() {
  if (!dbgFieldsEl) return;
  dbgFieldsEl.innerHTML = '';
  DEBUG_SCHEMA.forEach((field) => {
    const row = document.createElement('div');
    row.className = 'dbg-row';
    const label = document.createElement('label');
    label.textContent = field.label;
    row.appendChild(label);

    if (field.type === 'bool') {
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.id = `dbg-field-${field.key}`;
      inp.checked = Boolean(debugConfig[field.key]);
      inp.addEventListener('change', () => {
        debugConfig[field.key] = inp.checked;
        saveDebugConfig(debugConfig);
        renderSerializedPreview();
      });
      row.appendChild(inp);
    } else if (field.type === 'range') {
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.id = `dbg-field-${field.key}`;
      inp.min = field.min;
      inp.max = field.max;
      inp.step = field.step;
      inp.value = debugConfig[field.key];
      const valSpan = document.createElement('span');
      valSpan.className = 'dbg-val';
      valSpan.textContent = `${debugConfig[field.key]}${field.suffix || ''}`;
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        debugConfig[field.key] = v;
        valSpan.textContent = `${v}${field.suffix || ''}`;
        if (IS_DEBUG_MODE && field.key === 'timeScale') state.timeScale = v;
        saveDebugConfig(debugConfig);
        renderSerializedPreview();
      });
      row.appendChild(inp);
      row.appendChild(valSpan);
    } else {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.id = `dbg-field-${field.key}`;
      inp.min = field.min;
      inp.max = field.max;
      inp.step = field.step;
      inp.value = debugConfig[field.key];
      inp.addEventListener('change', () => {
        debugConfig[field.key] = Number(inp.value);
        saveDebugConfig(debugConfig);
        renderSerializedPreview();
      });
      row.appendChild(inp);
    }
    dbgFieldsEl.appendChild(row);
  });
  renderSerializedPreview();
}

buildDebugInspector();

if (IS_DEBUG_MODE) {
  if (btnModeToggle) {
    btnModeToggle.textContent = `🧪 Debug: ON (${state.timeScale}x)`;
    btnModeToggle.classList.add('debug-active');
  }
  window.__game = {
    PROD_CONFIG, debugConfig, ACTIVE_CFG, state, runMeta, calcExpenseBreakdown, calcFleetPower, triggerBankruptcy, couriers, dropCounter, stagingTable, dockOutputs, dockBranches, conveyorBoxes, pads, player, customers, extraHelpers, CASH_DESK, forkliftState, FORKLIFT_BAYS,
    get helper() { return helperNPC; },
  };
}

if (btnModeToggle) {
  btnModeToggle.addEventListener('click', () => {
    endJoystick();
    if (debugDrawer) {
      const open = debugDrawer.style.display === 'flex';
      debugDrawer.style.display = open ? 'none' : 'flex';
    }
  });
}
if (dbgCloseBtn) {
  dbgCloseBtn.addEventListener('click', () => {
    if (debugDrawer) debugDrawer.style.display = 'none';
  });
}
if (dbgApplyBtn) {
  dbgApplyBtn.addEventListener('click', () => {
    saveDebugConfig(debugConfig);
    location.reload();
  });
}
if (dbgCashBtn) {
  dbgCashBtn.addEventListener('click', () => {
    state.cash += 10000;
    playFanfare();
    updateHUD();
  });
}
if (dbgMaxBtn) {
  dbgMaxBtn.addEventListener('click', () => {
    if (!state.northExpanded) unlockMaxedShowcase();
  });
}
if (dbgBillBtn) {
  dbgBillBtn.addEventListener('click', () => {
    state.billTimer = 0.1;
  });
}
if (dbgResetBtn) {
  dbgResetBtn.addEventListener('click', () => {
    clearAllSerializedData();
    location.reload();
  });
}

// Automated in-game QA (strictly localhost-only with ?selftest in URL).
if (IS_SELFTEST) {
  const panel = document.createElement('pre');
  panel.id = 'selftest';
  panel.style.cssText = 'position:fixed;left:8px;bottom:40px;z-index:99;background:rgba(0,0,0,0.85);color:#fff;font:12px monospace;padding:8px;max-width:560px;white-space:pre-wrap;';
  document.body.appendChild(panel);
  const log = (s) => (panel.textContent += s + '\n');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (name, ok, info) => log(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${info}`);
  const errors = [];
  window.addEventListener('error', (e) => errors.push(e.message));

  (async () => {
    log('SELFTEST RUNNING...');
    await sleep(500);
    state.cash = 5000;
    state.billTimer = 9999;

    player.position.set(-0.2, 0, -3.2);
    await sleep(600);
    check('Conveyor bought', state.conveyorUnlocked, `unlocked=${state.conveyorUnlocked}`);
    player.position.set(0, 0, 2.5);
    await sleep(300);

    player.position.set(-5.0, 0, -5.6);
    await sleep(600);
    check('Clerk hired', state.clerkUnlocked && !!clerkNPC, `clerk=${state.clerkUnlocked}`);
    check('Clerk upgradeable', state.clerkLevel === 1 && pads.some((p) => p.active && p.label === 'CLERK LV.2'), `lv=${state.clerkLevel}`);
    player.position.set(0, 0, 2.5);
    await sleep(300);

    player.position.set(-1.5, 0, -7.6);
    await sleep(600);
    check('Helper hired', !!helperNPC, `helper=${!!helperNPC}`);
    player.position.set(-8, 0, 3);
    await sleep(300);

    const cashBefore = state.cash;
    let helperNearCounter = 0, helperNearStaging = 0, samples = 0, stagingMax = 0, beltMax = 0;
    const statesSeen = new Set();
    for (let i = 0; i < 48; i++) {
      await sleep(500);
      samples++;
      const hp = helperNPC.position;
      if (Math.hypot(hp.x - dropCounter.x, hp.z - (dropCounter.z + 1.5)) < 1) helperNearCounter++;
      const nearStg = Math.hypot(hp.x - stagingTable.x, hp.z - (stagingTable.z + 1.5)) < 1.3;
      const nearDockOut = Math.hypot(hp.x - dockOutputs[0].x, hp.z - (dockOutputs[0].z + 1.35)) < 1.3;
      if (nearStg || nearDockOut) helperNearStaging++;
      stagingMax = Math.max(stagingMax, stagingTable.items.length, dockOutputs[0].items.length);
      beltMax = Math.max(beltMax, conveyorBoxes.length);
      couriers.forEach((c) => statesSeen.add(c.state));
    }
    check('Boxes flow on conveyor', beltMax > 0, `max boxes on belt=${beltMax}`);
    check('Boxes reach output station / get picked', stagingMax > 0 || helperNearStaging > 0, `output max=${stagingMax}`);
    check('Helper uses OUTPUT, not counter', helperNearCounter === 0 && helperNearStaging > 0, `nearCounter=${helperNearCounter}, nearOutput=${helperNearStaging} of ${samples}`);
    check('Couriers deliver', statesSeen.has('outbound') && statesSeen.has('inbound'), `states=${[...statesSeen].join(',')}`);
    check('Cash increases from deliveries', state.cash > cashBefore, `${cashBefore} -> ${state.cash}`);

    const carryBefore = state.maxCarry;
    player.position.set(-13.2, 0, -6.8);
    await sleep(1500);
    check('Repeatable pad buys only once while standing', state.maxCarry === carryBefore + 2, `${carryBefore} -> ${state.maxCarry}`);
    player.position.set(-8, 0, 3);
    await sleep(300);
    player.position.set(-13.2, 0, -6.8);
    await sleep(500);
    check('Re-enter pad buys again', state.maxCarry === carryBefore + 4, `now=${state.maxCarry}`);
    player.position.set(-8, 0, 3);
    await sleep(300);

    const tierBefore = couriers[0].tier;
    player.position.set(2, 0, 1.15);
    await sleep(1500);
    check('Vehicle upgrade +1 only', couriers[0].tier === tierBefore + 1, `${tierBefore} -> ${couriers[0].tier}`);
    player.position.set(-8, 0, 3);
    await sleep(300);
    player.position.set(2, 0, 1.15);
    await sleep(500);
    player.position.set(-8, 0, 3);
    await sleep(300);
    player.position.set(2, 0, 1.15);
    await sleep(500);
    check('Truck max level & pad clears', couriers[0].tier === 3 && !couriers[0].upgradePad, `tier=${couriers[0].tier}, pad=${!!couriers[0].upgradePad}`);
    player.position.set(-8, 0, 3);
    await sleep(300);

    player.position.set(6, 0, 4.0);
    await sleep(600);
    check('2nd courier added', couriers.length === 2, `couriers=${couriers.length}`);
    const has3rdPad = pads.some((p) => p.active && p.label === '3RD COURIER');
    check('3rd courier pad appears', has3rdPad, `${has3rdPad}`);
    player.position.set(-8, 0, 3);

    state.billTimer = 0.1;
    await sleep(500);
    const billShown = state.pendingBill > 0 && billBanner.style.display === 'flex';
    check('Bill appears', billShown, `pending=${state.pendingBill}`);
    const cashPreBill = state.cash;
    const due = state.pendingBill;
    await sleep((BILL_GRACE + 0.5) * 1000);
    check('Bill auto-charged', state.pendingBill === 0 && state.cash <= cashPreBill - due + 500, `due=${due}, cash ${cashPreBill} -> ${state.cash}`);

    check('No runtime errors', errors.length === 0, errors.join(' ; ') || 'none');
    log('SELFTEST DONE');
  })();
}

// Showcase / Maxed-out test mode (starts with widest & fully upgraded facility + 5 dock-matched outputs + upgradeable Waiting Area & Patience pads!)
function unlockMaxedShowcase() {
  state.cash = 148520;
  state.billTimer = 14; // Showcase: triggers realistic itemized expense breakdown after 14s so user can test it!
  state.conveyorUnlocked = true;
  state.conveyorLevel = 3;
  state.helperUnlocked = true;
  state.clerkUnlocked = true;
  state.clerkLevel = 2;
  state.staffLevel = 2;
  state.eastExpanded = true;
  state.northExpanded = true;
  state.line2Unlocked = true;
  state.autoLoaderUnlocked = true;
  state.megaScannerUnlocked = true;
  state.waitingCapacity = 5;

  beltMesh.visible = true;
  stagingTable.mesh.visible = true;
  dockLoadersGroup.visible = true;

  rebuildWarehouseShell(false);

  // Clear expansion pads EXCEPT clerkUpgradePad so user can test upgrading it!
  pads.forEach((p) => {
    if (p !== clerkUpgradePad) removePad(p);
  });
  if (clerkUpgradePad) {
    clerkUpgradePad.cost = CLERK_UPGRADE_COSTS[2];
    clerkUpgradePad.label = 'CLERK LV.3';
    refreshPadLabel(clerkUpgradePad);
  }

  // Clean up any existing extra couriers & helpers so Unlock All never duplicates vehicles/NPCs!
  for (let i = couriers.length - 1; i >= 1; i--) {
    scene.remove(couriers[i].mesh);
    if (couriers[i].upgradePad) removePad(couriers[i].upgradePad);
    couriers.splice(i, 1);
  }
  while (extraHelpers.length > 0) scene.remove(extraHelpers.pop());
  if (helperNPC) { scene.remove(helperNPC); helperNPC = null; }
  if (clerkNPC) { scene.remove(clerkNPC); clerkNPC = null; }

  // Populate all 5 docks: 2 Maxed Cargo Trucks (Docks 1-2), 2 Vans (Docks 3-4), 1 Moto (Dock 5) — non-maxed docks keep live upgrade pads!
  const dockTiers = [3, 3, 2, 2, 1];
  couriers[0].tier = dockTiers[0];
  couriers[0].homeX = DOCK_XS[0];
  couriers[0].homeZ = 3.9;
  if (couriers[0].upgradePad) { removePad(couriers[0].upgradePad); couriers[0].upgradePad = null; }
  scene.remove(couriers[0].mesh);
  couriers[0].mesh = createVehicleMesh(dockTiers[0]);
  couriers[0].mesh.position.set(DOCK_XS[0], 0, 3.9);
  createVehicleUpgradePad(couriers[0]);

  for (let i = 1; i < DOCK_XS.length; i++) {
    const c = {
      homeX: DOCK_XS[i],
      homeZ: 3.9,
      tier: dockTiers[i],
      boxes: [],
      state: 'waiting',
      idle: 0,
      path: [],
      mesh: createVehicleMesh(dockTiers[i]),
      upgradePad: null,
    };
    c.mesh.position.set(c.homeX, 0, c.homeZ);
    couriers.push(c);
    createVehicleUpgradePad(c);
  }

  // Activate all 5 conveyor outputs (1-to-1 with the 5 dock slots!) + Belt Upgrade Pad (Lv.3 -> Lv.5)
  applyConveyorLevelStats();
  syncDockConveyors();
  spawnConveyorUpgradePad();

  // Spawn Cargo Receptionist behind dropCounter + Staff Level upgrade pad (Lv.2 -> Lv.5)
  clerkNPC = createCharacter('#0f172a', '#1e3a8a', '#38bdf8');
  clerkNPC.position.set(dropCounter.x, 0, dropCounter.z - 1.35);
  clerkNPC.rotation.y = 0;
  spawnStaffUpgradePad();

  // Spawn 3 Helpers assigned across the 5 dock output stations
  helperNPC = createCharacter('#f97316', '#1e3a8a', '#facc15');
  helperNPC.position.set(2.0, 0, 1.5);
  helperNPC.userData.carry = [];
  helperNPC.userData.state = 'collect';
  helperNPC.userData.timer = 0;
  spawnExtraHelper(10.0, 1.5, '#22c55e', '#f8fafc', dockOutputs[2]);
  spawnExtraHelper(18.0, 1.5, '#ef4444', '#facc15', dockOutputs[4]);
  if (staffUpgradePad && staffUpgradePad.active) refreshPadLabel(staffUpgradePad);

  // Pre-seed boxes across dropCounter, Hub 1, and all 5 dock outputs!
  dropCounter.items.push('normal', 'normal', 'express', 'normal', 'normal', 'normal');
  syncStation(dropCounter);
  stagingTable.items.push('normal', 'normal', 'normal', 'normal', 'normal', 'normal');
  syncStation(stagingTable);
  dockOutputs.forEach((st) => {
    st.items.push('normal', 'express');
    syncStation(st);
  });
  depositCashOnDesk(60);

  // Activate wall-to-wall autonomous Forklift quietly in showcase mode & sync final Tier 4 architecture + skins!
  ensureForkliftActive(true);
  lastShopDesignTier = getShopDesignTier();
  applyAllSkinsLive();

  // Position player nicely in the center of the hub
  player.position.set(4.0, 0, -4.5);
  camera.position.set(4.0 - 4.2, camTarget.y, -4.5 + camTarget.z);
}

// =====================================================================
// 7-DAY DAILY RETURN BONUS & FULL EMPIRE CLOUD AUTO-SAVE (Retention Booster!)
// =====================================================================
const EMPIRE_SAVE_KEY = 'cargo_empire_save_v1';
const DAILY_STORAGE_KEY = 'cargo_empire_daily_v1';
const DAILY_REWARDS = [
  { day: 1, icon: '💵', base: 60 },
  { day: 2, icon: '💰', base: 130 },
  { day: 3, icon: '📦', base: 240 },
  { day: 4, icon: '🚚', base: 420 },
  { day: 5, icon: '⚡', base: 750 },
  { day: 6, icon: '💎', base: 1300 },
  { day: 7, icon: '👑', base: 2500 },
];

const btnDaily = document.getElementById('btn-daily');
const dailyBadgeEl = document.getElementById('daily-badge');
const dailyModal = document.getElementById('daily-modal');
const btnDailyClose = document.getElementById('btn-daily-close');
const dailyGridEl = document.getElementById('daily-grid');
const dailySubEl = document.getElementById('daily-sub');
const btnDailyClaim = document.getElementById('btn-daily-claim');

function getTodayDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getDateDiffDays(prevKey, todayKey) {
  if (!prevKey || !todayKey) return 99;
  const a = new Date(`${prevKey}T00:00:00Z`);
  const b = new Date(`${todayKey}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

const dailyState = { streak: 0, lastClaimDate: '' };

function loadDailyState() {
  try {
    const raw = CrazySDK.storage.getItem(DAILY_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      dailyState.streak = Math.max(0, Math.min(7, Number(p?.streak) || 0));
      dailyState.lastClaimDate = typeof p?.lastClaimDate === 'string' ? p.lastClaimDate : '';
    }
  } catch {}
}

function saveDailyState() {
  try {
    CrazySDK.storage.setItem(DAILY_STORAGE_KEY, JSON.stringify(dailyState));
  } catch {}
}

function canClaimDailyToday() {
  return dailyState.lastClaimDate !== getTodayDateKey();
}

function getActiveDailyDayIndex() {
  const today = getTodayDateKey();
  if (!dailyState.lastClaimDate) return 0; // Day 1
  if (dailyState.lastClaimDate === today) return Math.max(0, dailyState.streak - 1);
  const diff = getDateDiffDays(dailyState.lastClaimDate, today);
  if (diff === 1) return dailyState.streak >= 7 ? 0 : dailyState.streak; // continue streak!
  return 0; // missed a day -> reset to Day 1
}

function getScaledDailyAmount(base) {
  const scale = Math.min(8, Math.max(1, getEconomyScale() * 0.75));
  const raw = base * scale;
  const step = raw >= 1000 ? 50 : raw >= 200 ? 10 : 5;
  return Math.max(base, Math.round(raw / step) * step);
}

function updateDailyButtonUI() {
  const ready = canClaimDailyToday();
  if (btnDaily) btnDaily.classList.toggle('ready', ready);
  if (dailyBadgeEl) dailyBadgeEl.textContent = ready ? '[CLAIM!]' : '[✓]';
}

function renderDailyModal() {
  if (!dailyGridEl) return;
  const ready = canClaimDailyToday();
  const activeIdx = getActiveDailyDayIndex();
  dailyGridEl.innerHTML = '';

  DAILY_REWARDS.forEach((item, idx) => {
    const isClaimed = ready ? idx < activeIdx : idx <= activeIdx;
    const isCurrent = ready && idx === activeIdx;
    const amt = getScaledDailyAmount(item.base);
    const card = document.createElement('div');
    card.className = `daily-card${item.day === 7 ? ' day7' : ''}${isClaimed ? ' claimed' : isCurrent ? ' current' : ''}`;
    card.innerHTML = `
      <span class="daily-day">DAY ${item.day}</span>
      <span class="daily-ico">${isClaimed ? '✅' : item.icon}</span>
      <span class="daily-amt">+$${amt.toLocaleString('en-US')}</span>
    `;
    dailyGridEl.appendChild(card);
  });

  if (dailySubEl) {
    dailySubEl.textContent = ready
      ? `Day ${activeIdx + 1} reward ready! Come back daily to reach the Day 7 Jackpot.`
      : `Streak: Day ${activeIdx + 1} claimed today! Return tomorrow for Day ${activeIdx >= 6 ? 1 : activeIdx + 2}.`;
  }
  if (btnDailyClaim) {
    const todayAmt = getScaledDailyAmount(DAILY_REWARDS[activeIdx].base);
    btnDailyClaim.disabled = !ready;
    btnDailyClaim.textContent = ready
      ? `🎁 Claim +$${todayAmt.toLocaleString('en-US')}`
      : '✅ Claimed Today — See You Tomorrow!';
  }
  updateDailyButtonUI();
}

function claimDailyReward() {
  if (!canClaimDailyToday()) return;
  const idx = getActiveDailyDayIndex();
  const amt = getScaledDailyAmount(DAILY_REWARDS[idx].base);
  dailyState.streak = idx + 1;
  dailyState.lastClaimDate = getTodayDateKey();
  saveDailyState();

  state.cash += amt;
  if (state.cash > state.peakCash) state.peakCash = state.cash;
  spawnBurst(player.position.x, 1.8, player.position.z, '#fde047', 24);
  spawnFloatingText(player.position.clone().add(new THREE.Vector3(0, 2.3, 0)), `🎁 DAILY +$${amt.toLocaleString('en-US')}!`, '#fde047');
  playFanfare();
  CrazySDK.happytime();
  saveEmpireProgress();
  updateHUD();
  renderDailyModal();
}

if (btnDaily) {
  btnDaily.addEventListener('click', () => {
    endJoystick();
    renderDailyModal();
    if (dailyModal) dailyModal.style.display = 'flex';
  });
}
if (btnDailyClose) {
  btnDailyClose.addEventListener('click', () => {
    if (dailyModal) dailyModal.style.display = 'none';
  });
}
if (btnDailyClaim) btnDailyClaim.addEventListener('click', claimDailyReward);
loadDailyState();
updateDailyButtonUI();

let _empireRestoredOnce = false;
function clearActiveRunSave() {
  try {
    CrazySDK.storage.removeItem(EMPIRE_SAVE_KEY);
  } catch {}
}

function saveEmpireProgress() {
  if (_isRestoringSave || state.bankrupt || IS_DEBUG_MODE || IS_SELFTEST) return;
  if (IS_LOCAL_HOST && new URLSearchParams(location.search).has('maxed')) return;
  // Don't persist an untouched fresh run with 0 progress
  if (state.purchaseLog.length === 0 && state.shippedCount === 0 && state.cash === PROD_CONFIG.startingCash && elapsed < 10) return;

  const snap = {
    v: 1,
    cash: Math.round(state.cash),
    deskCash: Math.round(typeof CASH_DESK !== 'undefined' ? CASH_DESK.amount : 0),
    intlDeskCash: Math.round(typeof INTL_CASH_DESK !== 'undefined' ? INTL_CASH_DESK.amount : 0),
    shippedCount: state.shippedCount,
    gameDay: state.gameDay,
    dayTimer: Math.round(state.dayTimer),
    rushDay: Boolean(state.rushDay),
    satisfaction: Math.round(state.satisfaction),
    brandValue: Math.round(state.brandValue * 10) / 10,
    brandTierIdx: state.brandTierIdx,
    billTimer: Math.max(15, Math.round(state.billTimer)),
    achievementsUnlocked: state.achievementsUnlocked.slice(),
    achievementsClaimed: state.achievementsClaimed.slice(),
    totalEarned: Math.round(state.totalEarned),
    totalBillsPaid: Math.round(state.totalBillsPaid),
    peakCash: Math.round(state.peakCash),
    cycleRevenue: Math.round(state.cycleRevenue),
    elapsed: Math.round(elapsed),
    activeShop: state.activeShop,
    purchaseLog: state.purchaseLog.slice(),
  };
  try {
    CrazySDK.storage.setItem(EMPIRE_SAVE_KEY, JSON.stringify(snap));
  } catch {}
}

function restoreEmpireProgress() {
  if (_empireRestoredOnce || IS_DEBUG_MODE || IS_SELFTEST) return false;
  if (IS_LOCAL_HOST && new URLSearchParams(location.search).has('maxed')) return false;
  let snap = null;
  try {
    const raw = CrazySDK.storage.getItem(EMPIRE_SAVE_KEY);
    if (!raw) return false;
    snap = JSON.parse(raw);
    if (!snap || snap.v !== 1) return false;
  } catch {
    return false;
  }

  _empireRestoredOnce = true;
  _isRestoringSave = true;
  try {
    const log = Array.isArray(snap.purchaseLog) ? snap.purchaseLog : [];
    const replayed = [];
    for (let i = 0; i < log.length; i++) {
      const entry = log[i];
      if (!entry) continue;
      if (entry.type === 'intl_hub') {
        if (!state.intlUnlocked) {
          buildInternationalShop();
          replayed.push(entry);
        }
        continue;
      }
      // Match exact pad by coordinates + label first, then fallback to coordinates
      let pad = pads.find(
        (p) => p.active && Math.round(p.x * 10) === entry.x && Math.round(p.z * 10) === entry.z && p.label === entry.l
      );
      if (!pad) {
        pad = pads.find(
          (p) => p.active && Math.round(p.x * 10) === entry.x && Math.round(p.z * 10) === entry.z
        );
      }
      if (pad) {
        pad.onBuy(pad);
        if (!pad.repeatable) removePad(pad);
        replayed.push(entry);
      }
    }
    state.purchaseLog = replayed;

    if (typeof snap.cash === 'number' && Number.isFinite(snap.cash)) state.cash = Math.max(0, snap.cash);
    if (typeof snap.shippedCount === 'number') state.shippedCount = Math.max(0, snap.shippedCount);
    if (typeof snap.gameDay === 'number') state.gameDay = Math.max(1, snap.gameDay);
    if (typeof snap.dayTimer === 'number') state.dayTimer = Math.max(0, Math.min(DAY_DURATION - 1, snap.dayTimer));
    state.rushDay = Boolean(snap.rushDay);
    if (typeof snap.satisfaction === 'number') state.satisfaction = THREE.MathUtils.clamp(snap.satisfaction, 15, 100);
    if (typeof snap.brandValue === 'number') state.brandValue = THREE.MathUtils.clamp(snap.brandValue, 0, 100);
    state.brandTierIdx = getBrandTierIndex(state.brandValue);
    if (typeof snap.billTimer === 'number') state.billTimer = Math.max(15, snap.billTimer);
    if (Array.isArray(snap.achievementsUnlocked)) state.achievementsUnlocked = snap.achievementsUnlocked.slice();
    if (Array.isArray(snap.achievementsClaimed)) state.achievementsClaimed = snap.achievementsClaimed.slice();
    if (typeof snap.totalEarned === 'number') state.totalEarned = Math.max(0, snap.totalEarned);
    if (typeof snap.totalBillsPaid === 'number') state.totalBillsPaid = Math.max(0, snap.totalBillsPaid);
    if (typeof snap.peakCash === 'number') state.peakCash = Math.max(state.cash, snap.peakCash);
    if (typeof snap.cycleRevenue === 'number') state.cycleRevenue = Math.max(0, snap.cycleRevenue);
    if (typeof snap.elapsed === 'number') elapsed = Math.max(0, snap.elapsed);

    if (typeof CASH_DESK !== 'undefined' && typeof snap.deskCash === 'number' && snap.deskCash > 0) {
      CASH_DESK.amount = snap.deskCash;
      syncCashDeskVisuals();
    }
    if (state.intlUnlocked && typeof INTL_CASH_DESK !== 'undefined' && typeof snap.intlDeskCash === 'number' && snap.intlDeskCash > 0) {
      INTL_CASH_DESK.amount = snap.intlDeskCash;
      syncIntlCashDeskVisuals();
    }
    if (state.purchaseLog.length > 0 || state.shippedCount > 0) {
      tutDone = true;
      hideTutorialArrows();
      setTutGlow([]);
      if (tutCardEl) tutCardEl.style.display = 'none';
    }
    syncLevelBasedPlayerStats(false);
    applyAllSkinsLive();
    rebuildShopDecor();
    if (state.intlUnlocked && snap.activeShop === 'intl') switchToShop('intl');
    updateHUD();
  } finally {
    _isRestoringSave = false;
  }
  showSysToast(`💾 Empire restored! Day ${state.gameDay} • Fleet Lv. ${calcFleetLevel()}`, 3200);
  return true;
}

window.addEventListener('pagehide', saveEmpireProgress);
window.addEventListener('beforeunload', saveEmpireProgress);

// Default startup uses PROD_CONFIG (Debug OFF). Localhost-only ?maxed showcase.
if (IS_LOCAL_HOST && ((IS_DEBUG_MODE && debugConfig.startMaxed) || new URLSearchParams(location.search).has('maxed'))) {
  unlockMaxedShowcase();
} else {
  restoreEmpireProgress();
}

function hydrateFromCloudStorage() {
  loadUserSettings();
  applyGraphicsQuality(userSettings.lowGfx);
  syncAudioContextState();
  updateSettingsUI();

  const freshMeta = loadRunMeta();
  Object.assign(runMeta, freshMeta);

  loadSkins();
  applyAllSkinsLive();
  rebuildShopDecor();

  loadDailyState();
  updateDailyButtonUI();

  // If Cloud Save holds an empire and local storage hadn't already restored one, hydrate it now!
  if (!_empireRestoredOnce && state.purchaseLog.length === 0 && state.shippedCount === 0) {
    restoreEmpireProgress();
  }

  try {
    if (CrazySDK.storage.getItem(TUTORIAL_STORAGE_KEY) === 'done') {
      tutDone = true;
      hideTutorialArrows();
      setTutGlow([]);
      if (tutCardEl) tutCardEl.style.display = 'none';
    }
  } catch {}

  // Returning player on a new calendar day -> gently pop Daily Login Bonus after 1.5s!
  if (dailyState.lastClaimDate && canClaimDailyToday() && !state.bankrupt) {
    setTimeout(() => {
      if (!state.bankrupt && !state.paused && !state.adActive && canClaimDailyToday()) {
        renderDailyModal();
        if (dailyModal) dailyModal.style.display = 'flex';
      }
    }, 1500);
  }
}

setLoadingProgress(80, IS_NATIVE_CAPACITOR ? 'Initializing Game Services...' : 'Connecting to CrazyGames...');
updateHUD();
animate();

CrazySDK.init().then(() => {
  hydrateFromCloudStorage();
  setLoadingProgress(100, 'Ready!');
  CrazySDK.loadingStop();
  if (loadingScreenEl) {
    loadingScreenEl.classList.add('hidden');
    setTimeout(() => {
      if (loadingScreenEl) loadingScreenEl.style.display = 'none';
    }, 380);
  }
  syncGameplayState();
});
