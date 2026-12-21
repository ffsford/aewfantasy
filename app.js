// =====================================================
// AEW Fantasy League (Supabase live version). Season name comes from settings.season_name.
// =====================================================

const FO_TYPES = {
  wheel: { name: 'Wheel Of Boom', bankable: false },
  forced_trade: { name: 'Forced Trade', bankable: true },
  waiver_bank: { name: 'Waiver In The Bank', bankable: true },
  ppv_week: { name: 'PPV Week', bankable: true },
  waiver_disrupter: { name: 'Waiver Disrupter', bankable: true }
};

const WHEEL_SEGMENTS = [
  { label: '+20 Points', color: '#3b82f6', effect: 'points', value: 20 },
  { label: '+30 Points', color: '#8b5cf6', effect: 'points', value: 30 },
  { label: '+40 Points', color: '#ec4899', effect: 'points', value: 40 },
  { label: '+50 Points', color: '#ef4444', effect: 'points', value: 50 },
  { label: 'Roster → 9', color: '#10b981', effect: 'roster9', value: null },
  { label: 'Steal 5 pts\n(from all)', color: '#f59e0b', effect: 'steal5', value: null }
];

const SCORING = [
  { action: 'Lose a match / No Contest', tv: 1, ppv: 2, section: 'non-title' },
  { action: 'Draw / DQ Win', tv: 2, ppv: 4, section: 'non-title' },
  { action: 'Win a match', tv: 3, ppv: 6, section: 'non-title' },
  { action: 'Lose Non-AEW Title match (ROH, NJPW, etc)', tv: 3, ppv: 6, section: 'non-aew' },
  { action: 'Defend Non-AEW Title', tv: 4, ppv: 8, section: 'non-aew' },
  { action: 'Become new Non-AEW Champion', tv: 5, ppv: 10, section: 'non-aew' },
  { action: 'Lose TNT/TBS/International/Tags/Continental Title match', tv: 4, ppv: 8, section: 'mid' },
  { action: 'Defend TNT/TBS/International/Tags/Continental Title', tv: 5, ppv: 10, section: 'mid' },
  { action: 'Become new TNT/TBS/International/Tags/Continental Champion', tv: 6, ppv: 12, section: 'mid' },
  { action: 'Lose Men / Women\'s World Title match', tv: 7, ppv: 14, section: 'world' },
  { action: 'Defend Men / Women\'s World Title', tv: 8, ppv: 16, section: 'world' },
  { action: 'Become new Men / Women\'s World Champion', tv: 9, ppv: 18, section: 'world' }
];

/**
 * Hard-coded Season 9 scoring engine.
 * Title rows REPLACE a generic win/loss — never stack "Win a match" on top of defend/become/lose title.
 * Bonuses that never double: tag roster bonus, rivalry roster bonus, multi ending, tournament.
 */
const SCORING_BONUSES = {
  // Applied to FANTASY PLAYER (team owner), not the wrestler. NEVER doubled on PPV (same $ on TV and PPV).
  // Tag: X of your wrestlers on the SAME team/side → +X points (X>=2).
  // Rivalry: +2 for EACH pair of your wrestlers on OPPOSITE sides in the match.
  // Dynamite #361 (2026-09-02) live examples:
  //   Cliff: Swerve + Creed same side (Trios) → tag +2
  //   Evan: Ospreay vs Connors (5v5) → rivalry +2
  //   Bito: Andrade vs Ricochet (5v5) → rivalry +2
  //   Brian: Kidd + Liona + Kaun same side (5v5) → tag +3
  //   Brian: Bayne vs Windsor → rivalry +2
  //   Totes: Kidd + Liona + Kaun same side (5v5) → tag +3
  multiPersonEnding: 1,
  tournamentOpening: 1,
  tournamentAdditional: 2,
  tournamentFinals: 3,
  rivalryPerOpposingPair: 2
};

const WRESTLER_ALIASES = {
  'kofi kingston': 'kofi',
  'austin creed': 'austin creed',
  'andrade el idolo': 'andrade',
  'andrade el ídolo': 'andrade',
  'will ospreay': 'will ospreay',
  'dezmond xavier': 'dezmond xavier',
  'zachary wentz': 'zachary wentz'
};

function canonWrestlerName(n) {
  const k = String(n || '').toLowerCase().trim().replace(/\s+/g, ' ');
  return WRESTLER_ALIASES[k] || k;
}

function rosterNameSet(roster) {
  return new Set((roster || []).map(canonWrestlerName).filter(Boolean));
}

/**
 * Tag Team Bonus (player-level).
 * Count how many of this owner's roster wrestlers are on the same side in the match.
 * If 2+ on one side → owner gets +count for that side.
 * Multiple sides possible only in weird bookings; we sum each qualifying side.
 * @param {string[]} roster - owner's wrestler names
 * @param {string[][]} sides - array of teams/sides, each an array of names in the match
 * @returns {{ points: number, breakdown: string[] }}
 */
function computeTagTeamBonus(roster, sides) {
  const rosterSet = rosterNameSet(roster);
  let points = 0;
  const breakdown = [];
  (sides || []).forEach((side, idx) => {
    const mine = (side || []).filter(w => rosterSet.has(canonWrestlerName(w)));
    if (mine.length >= 2) {
      points += mine.length;
      breakdown.push('Tag bonus +' + mine.length + ' (' + mine.join(', ') + ' teaming)');
    }
  });
  return { points, breakdown };
}

/**
 * Rivalry Bonus (player-level).
 * For every pair of the owner's wrestlers who appear on OPPOSITE sides → +2.
 * Example: A,B,C all on roster in A vs B vs C vs D → pairs AB,AC,BC = 3×2 = 6.
 * Example: A&B vs C&D with A,B,C on roster → AC, BC = 2×2 = 4 rivalry (tag separate).
 * @param {string[]} roster
 * @param {string[][]} sides
 */
function computeRivalryBonus(roster, sides) {
  const rosterSet = rosterNameSet(roster);
  const perPair = SCORING_BONUSES.rivalryPerOpposingPair;
  const myPlacements = [];
  (sides || []).forEach((side, sideIdx) => {
    (side || []).forEach(w => {
      const key = canonWrestlerName(w);
      if (rosterSet.has(key)) myPlacements.push({ name: w, sideIdx });
    });
  });
  let points = 0;
  const breakdown = [];
  for (let i = 0; i < myPlacements.length; i++) {
    for (let j = i + 1; j < myPlacements.length; j++) {
      if (myPlacements[i].sideIdx !== myPlacements[j].sideIdx) {
        points += perPair;
        breakdown.push('Rivalry +' + perPair + ' (' + myPlacements[i].name + ' vs ' + myPlacements[j].name + ')');
      }
    }
  }
  return { points, breakdown };
}

/**
 * Combined player bonuses for one match (tag + rivalry). Never PPV-doubled.
 * @param {string[]} roster - owner roster
 * @param {string[][]} sides - e.g. [['Matt Jackson','Nick Jackson'],['Dante Martin','Darius Martin']]
 */
function computePlayerMatchBonuses(roster, sides) {
  const tag = computeTagTeamBonus(roster, sides);
  const riv = computeRivalryBonus(roster, sides);
  return {
    points: tag.points + riv.points,
    breakdown: [...tag.breakdown, ...riv.breakdown],
    tag: tag.points,
    rivalry: riv.points
  };
}

/** Dynamite #361 fixtures — used when building an import draft */
const DYNAMITE_361_SIDES = {
  trios: [
    ['Swerve Strickland', 'Kofi', 'Austin Creed'],
    ['Dezmond Xavier', 'Myron Reed', 'Zachary Wentz']
  ],
  tnt: [['Darby Allin'], ['Mark Davis']],
  bayne: [['Megan Bayne'], ['Alex Windsor']],
  mox: [['Jon Moxley'], ['AR Fox']],
  main: [
    ['Will Ospreay', 'Andrade', 'Callum Newman', 'HENARE', 'Francesco Akira'],
    ['Gabe Kidd', 'Clark Connors', 'Ricochet', 'Bishop Kaun', 'Toa Liona']
  ]
};


const TITLE_TIERS = {
  none: null,
  non_aew: 'non-aew',   // ROH, NJPW, etc.
  mid: 'mid',           // TNT, TBS, International, Tag, Continental, National if treated as mid
  world: 'world'        // Men's / Women's World
};

function scoringPts(actionSubstring, isPpv) {
  const row = SCORING.find(r => r.action.toLowerCase().includes(actionSubstring.toLowerCase()));
  if (!row) return 0;
  return isPpv ? row.ppv : row.tv;
}

/**
 * Score one wrestler in one match.
 * @param {object} opts
 * @param {'win'|'lose'|'draw'|'dq_win'} opts.result
 * @param {'none'|'non_aew'|'mid'|'world'} opts.titleTier
 * @param {'none'|'defend'|'new'|'lose_title'} opts.titleOutcome  // lose_title = challenged and lost title match
 * @param {boolean} opts.isPpv
 * @param {boolean} opts.isMultiPerson  // 3+ wrestlers in match
 * @param {boolean} opts.scoredTheFall  // this wrestler got the pin/sub that ended it
 * @param {'none'|'opening'|'additional'|'finals'} opts.tournamentRound
 * @returns {{ total: number, breakdown: string[] }}
 */
function scoreWrestlerInMatch(opts) {
  const {
    result = 'lose',
    titleTier = 'none',
    titleOutcome = 'none',
    isPpv = false,
    isMultiPerson = false,
    scoredTheFall = false,
    tournamentRound = 'none'
  } = opts || {};

  let total = 0;
  const breakdown = [];
  const col = isPpv ? 'ppv' : 'tv';

  // --- Base result / title (mutually exclusive ladder) ---
  if (titleTier !== 'none' && titleOutcome !== 'none') {
    if (titleTier === 'mid') {
      if (titleOutcome === 'defend') {
        const p = isPpv ? 10 : 5;
        total += p; breakdown.push('Defend midcard title ' + p);
      } else if (titleOutcome === 'new') {
        const p = isPpv ? 12 : 6;
        total += p; breakdown.push('New midcard champion ' + p);
      } else if (titleOutcome === 'lose_title') {
        const p = isPpv ? 8 : 4;
        total += p; breakdown.push('Lose midcard title match ' + p);
      }
    } else if (titleTier === 'world') {
      if (titleOutcome === 'defend') {
        const p = isPpv ? 16 : 8;
        total += p; breakdown.push('Defend world title ' + p);
      } else if (titleOutcome === 'new') {
        const p = isPpv ? 18 : 9;
        total += p; breakdown.push('New world champion ' + p);
      } else if (titleOutcome === 'lose_title') {
        const p = isPpv ? 14 : 7;
        total += p; breakdown.push('Lose world title match ' + p);
      }
    } else if (titleTier === 'non_aew') {
      if (titleOutcome === 'defend') {
        const p = isPpv ? 8 : 4;
        total += p; breakdown.push('Defend non-AEW title ' + p);
      } else if (titleOutcome === 'new') {
        const p = isPpv ? 10 : 5;
        total += p; breakdown.push('New non-AEW champion ' + p);
      } else if (titleOutcome === 'lose_title') {
        const p = isPpv ? 6 : 3;
        total += p; breakdown.push('Lose non-AEW title match ' + p);
      }
    }
  } else {
    // Non-title outcome only
    if (result === 'win') {
      const p = isPpv ? 6 : 3;
      total += p; breakdown.push('Win ' + p);
    } else if (result === 'dq_win' || result === 'draw') {
      const p = isPpv ? 4 : 2;
      total += p; breakdown.push((result === 'draw' ? 'Draw' : 'DQ win') + ' ' + p);
    } else {
      const p = isPpv ? 2 : 1;
      total += p; breakdown.push('Lose/NC ' + p);
    }
  }

  // --- Wrestler bonuses (never doubled with the same bonus twice) ---
  if (isMultiPerson && scoredTheFall) {
    total += SCORING_BONUSES.multiPersonEnding;
    breakdown.push('End multi-person match +' + SCORING_BONUSES.multiPersonEnding);
  }

  if (tournamentRound === 'opening') {
    total += SCORING_BONUSES.tournamentOpening;
    breakdown.push('Tournament opening +' + SCORING_BONUSES.tournamentOpening);
  } else if (tournamentRound === 'additional') {
    total += SCORING_BONUSES.tournamentAdditional;
    breakdown.push('Tournament additional +' + SCORING_BONUSES.tournamentAdditional);
  } else if (tournamentRound === 'finals') {
    total += SCORING_BONUSES.tournamentFinals;
    breakdown.push('Tournament finals +' + SCORING_BONUSES.tournamentFinals);
  }

  return { total, breakdown };
}

/** Example: Maya World TBS defend in 4-way TV, she scores the fall → 5+1=6 */
function scoreShowImportExamples() {
  return {
    mayaWorldTbs4way: scoreWrestlerInMatch({
      result: 'win',
      titleTier: 'mid',
      titleOutcome: 'defend',
      isPpv: false,
      isMultiPerson: true,
      scoredTheFall: true
    }),
    moxleyCupSingles: scoreWrestlerInMatch({
      result: 'win',
      titleTier: 'none',
      titleOutcome: 'none',
      isPpv: false,
      isMultiPerson: false,
      scoredTheFall: true,
      tournamentRound: 'opening' // or additional depending on round
    })
  };
}


let data = {
  users: {},
  points: {},
  masterRoster: [],
  claims: {},
  foreignObjects: {},
  waiverDeadline: null
};

// ---------- Wrestler portraits ----------
// Static files in /portraits/ (GitHub Pages) + optional Supabase overrides
const STATIC_PORTRAITS = {
  'ace austin': 'portraits/Ace Austin.png',
  'action andretti': 'portraits/Action Andretti.png',
  'adam page': 'portraits/Adam Page.png',
  'hangman page': 'portraits/Adam Page.png',
  'hangman adam page': 'portraits/Adam Page.png',
  'alex shelley': 'portraits/Alex Shelley.png',
  'andrade': 'portraits/Andrade.png',
  'andrade el idolo': 'portraits/Andrade.png',
};

async function loadPortraits() {
  data.portraits = {};
  try {
    const { data: rows, error } = await window.supabaseClient
      .from('wrestler_portraits')
      .select('name, image_url');
    if (!error && rows) {
      rows.forEach(r => {
        if (r.name && r.image_url) {
          data.portraits[r.name.toLowerCase().trim()] = r.image_url;
        }
      });
    }
  } catch (e) {
    console.warn('wrestler_portraits table not available yet', e);
  }
}

function portraitUrl(name) {
  if (!name) return null;
  const key = name.toLowerCase().trim();
  // 1) DB / uploaded overrides
  if (data.portraits && data.portraits[key]) return data.portraits[key];
  // 2) Hardcoded aliases (Hangman → Adam Page, etc.)
  if (STATIC_PORTRAITS[key]) return STATIC_PORTRAITS[key];
  const soft = key.replace(/[^a-z0-9]+/g, ' ').trim();
  for (const [k, v] of Object.entries(STATIC_PORTRAITS)) {
    if (k.replace(/[^a-z0-9]+/g, ' ').trim() === soft) return v;
  }
  for (const [k, v] of Object.entries(data.portraits || {})) {
    if (k.replace(/[^a-z0-9]+/g, ' ').trim() === soft) return v;
  }
  // 3) Auto: file in /portraits/ named exactly like the wrestler
  //    GitHub Pages: keep spaces in path (browser encodes). Try .png first.
  const clean = name.trim();
  return 'portraits/' + clean + '.png';
}

function portraitHtml(name, sizeClass) {
  const sz = sizeClass || 'h-24 w-24';
  const url = portraitUrl(name);
  const initials = (name || '?').split(/\s+/).map(p => p[0] || '').join('').slice(0, 2).toUpperCase();
  const ph = `<div class="${sz} rounded bg-gray-800 flex items-center justify-center text-[10px] font-bold text-gray-500 flex-shrink-0 border border-gray-700">${initials}</div>`;
  if (!url) return ph;
  // Try .png; on fail try .jpg once; then show initials
  const onerr = "if(!this.dataset.tried){this.dataset.tried='1';this.src=this.src.replace(/\\.png$/i,'.jpg');return;} this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');";
  return `<img src="${url}" alt="" loading="lazy" decoding="async" class="${sz} rounded object-cover flex-shrink-0 border border-gray-700 bg-black" onerror="${onerr}" />` +
    `<div class="hidden ${sz} rounded bg-gray-800 flex items-center justify-center text-[10px] font-bold text-gray-500 flex-shrink-0 border border-gray-700">${initials}</div>`;
}

function fileToDataUrl(file, maxDim, maxBytes) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (file.size > maxBytes) {
      reject(new Error('Image too large (max ' + Math.round(maxBytes/1024) + ' KB)'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let w = img.width, h = img.height;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        w = Math.round(w * scale); h = Math.round(h * scale);
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('Could not read image'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function normalizeImageBasename(filename) {
  return filename.replace(/\\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().toLowerCase();
}

function findRosterNameForBasename(base) {
  const pool = data.masterRoster || [];
  const exact = pool.find(n => n.toLowerCase() === base);
  if (exact) return exact;
  const soft = base.replace(/[^a-z0-9]+/g, ' ').trim();
  return pool.find(n => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === soft) || null;
}

async function savePortraitToDb(name, dataUrl) {
  const { error } = await window.supabaseClient.from('wrestler_portraits').upsert({
    name,
    image_url: dataUrl,
    updated_at: new Date().toISOString()
  }, { onConflict: 'name' });
  if (!error) {
    data.portraits[name.toLowerCase().trim()] = dataUrl;
  }
  return !error;
}


// ---------- Season dates + Calendar ----------
const CAL_TYPES = {
  weekly_tv: 'Weekly TV',
  special_tv: 'Special',
  ppv: 'PPV',
  foreign_object: 'Foreign Object',
  draft: 'Draft',
  other: 'Other'
};

/** Normalize DB / legacy event_type values to canonical keys */
function normalizeEventType(t) {
  const s = String(t || '').toLowerCase().trim();
  if (!s) return 'other';
  if (s === 'ppv' || s.includes('ppv') || s.includes('ple')) return 'ppv';
  if (s === 'special_tv' || s === 'special' || s.startsWith('special')) return 'special_tv';
  if (s === 'weekly_tv' || s === 'weekly' || s.includes('weekly')) return 'weekly_tv';
  if (s === 'foreign_object' || s.includes('foreign')) return 'foreign_object';
  if (s === 'draft') return 'draft';
  return 'other';
}

const DOW = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

async function loadSeasonDates() {
  data.seasonStart = null;
  data.seasonEnd = null;
  data.nextPurgeDate = null;
  data.nextPurgeAt = null;
  data.purgeNotes = null;
  try {
    const { data: rows } = await window.supabaseClient.from('settings').select('key, value').in('key', [
      'season_start', 'season_end', 'next_purge_date', 'next_purge_at', 'purge_notes'
    ]);
    (rows || []).forEach(r => {
      if (r.key === 'season_start') data.seasonStart = r.value || null;
      if (r.key === 'season_end') data.seasonEnd = r.value || null;
      if (r.key === 'next_purge_date') data.nextPurgeDate = r.value || null;
      if (r.key === 'next_purge_at') data.nextPurgeAt = r.value || null;
      if (r.key === 'purge_notes') data.purgeNotes = r.value || null;
    });
    if (!data.nextPurgeAt && data.nextPurgeDate) {
      data.nextPurgeAt = data.nextPurgeDate + 'T12:00:00';
    }
  } catch (e) {
    console.warn('season dates', e);
  }
}

async function savePurgeSchedule(dateStr, timeStr, notes) {
  let iso = '';
  if (dateStr) {
    const t = timeStr || '12:00';
    iso = dateStr + 'T' + t + ':00';
  }
  await window.supabaseClient.from('settings').upsert({ key: 'next_purge_date', value: dateStr || '' });
  await window.supabaseClient.from('settings').upsert({ key: 'next_purge_at', value: iso });
  await window.supabaseClient.from('settings').upsert({ key: 'purge_notes', value: notes || '' });
  data.nextPurgeDate = dateStr || null;
  data.nextPurgeAt = iso || null;
  data.purgeNotes = notes || null;
}

function getLastPlacePin(division) {
  const teams = Object.entries(data.users)
    .filter(([_, u]) => u.division === division && !u.purged)
    .map(([pin, u]) => ({ pin, points: data.points[pin] || 0, name: u.name }))
    .sort((a, b) => a.points - b.points || a.name.localeCompare(b.name));
  return teams[0] || null;
}

async function checkAndRunScheduledPurge() {
  const whenStr = data.nextPurgeAt;
  if (!whenStr) return false;
  const when = new Date(whenStr);
  if (isNaN(when.getTime()) || Date.now() < when.getTime()) return false;

  try {
    const { error } = await window.supabaseClient.from('purge_log').insert({
      scheduled_for: whenStr,
      ran_at: new Date().toISOString()
    });
    if (error) {
      if (error.code === '23505' || String(error.message || '').toLowerCase().includes('duplicate')) {
        return false;
      }
      console.warn('purge_log claim failed', error);
      return false;
    }
  } catch (e) {
    console.warn('purge_log', e);
    return false;
  }

  await executePurgeCore({ auto: true });
  return true;
}

async function executePurgeCore(opts = {}) {
  const auto = !!opts.auto;
  const byDivVictim = getLeagueDivisions().map(d => ({ div: d, v: getLastPlacePin(d) })).filter(x => x.v);
  const eastVictim = byDivVictim.find(x => x.div === 'east')?.v || null;
  const westVictim = byDivVictim.find(x => x.div === 'west')?.v || null;
  if (!byDivVictim.length) {
    if (!auto) alert('No teams to purge.');
    return { ok: false, victims: [] };
  }

  if (!auto) {
    const lines = byDivVictim.map(x => divisionLabel(x.div).toUpperCase() + ': ' + x.v.name + ' (' + x.v.points + ' pts)');
    if (!confirm('PURGE these last-place teams?\n\n' + lines.join('\n') + '\n\nTheir rosters will go to free agency.')) {
      return { ok: false, victims: [] };
    }
  }

  const victims = byDivVictim.map(x => x.v);
  for (const v of victims) {
    const u = data.users[v.pin];
    await window.supabaseClient.from('teams').update({ roster: [], purged: true }).eq('pin', v.pin);
    if (u) { u.roster = []; u.purged = true; }
  }

  try {
    for (const v of victims) {
      const msg = 'RED ALERT: ' + v.name + ' has been PURGED from the league. Their roster is in free agency' + (isSharedRosterPool() ? ' for the whole league' : '') + '. Check the waiver deadline.';
      for (const [pin, u] of Object.entries(data.users)) {
        if (u.division && !u.readOnly) {
          await notifyTradeUpdate(pin, msg);
        }
      }
    }
  } catch (e) {
    console.warn('purge notify', e);
  }

  try {
    if (data.nextPurgeAt) {
      await window.supabaseClient.from('purge_log').update({
        east_pin: eastVictim?.pin || null,
        west_pin: westVictim?.pin || null
      }).eq('scheduled_for', data.nextPurgeAt);
    }
  } catch (e) {}
  // Every division's victim (purge_log.victims). Separate write: before the divisions
  // migration adds that column this one fails quietly and nothing else changes.
  try {
    if (data.nextPurgeAt) {
      const victimMap = {};
      byDivVictim.forEach(x => { victimMap[x.div] = x.v.pin; });
      await window.supabaseClient.from('purge_log').update({ victims: victimMap }).eq('scheduled_for', data.nextPurgeAt);
    }
  } catch (e) {}

  await loadAllData();
  renderStandings();
  renderLeagueRosters();
  if (typeof renderWaiver === 'function') renderWaiver();

  const summary = victims.map(v => v.name).join(', ');
  const el = document.getElementById('purge-run-msg');
  if (el) {
    el.textContent = (auto ? 'Auto-purge complete: ' : 'Purge complete: ') + summary;
    el.className = 'text-sm mt-2 text-emerald-400';
  }
  if (!auto) {
    alert('Purge complete.\n' + summary + '\nSet the waiver wire deadline so everyone can claim free agents.');
  } else {
    console.log('Auto-purge complete', summary);
  }
  return { ok: true, victims };
}

async function runPurgeNow() {
  if (typeof isReadOnlyViewer === 'function' && isReadOnlyViewer()) {
    alert('View only');
    return;
  }
  if (!isCommissioner()) {
    alert('Commissioner only');
    return;
  }
  await executePurgeCore({ auto: false });
}


async function saveSeasonDates(start, end) {
  if (isReadOnlyViewer()) return;
  await window.supabaseClient.from('settings').upsert({ key: 'season_start', value: start || '' });
  await window.supabaseClient.from('settings').upsert({ key: 'season_end', value: end || '' });
  data.seasonStart = start || null;
  data.seasonEnd = end || null;
}

// ---------- New season + season lineup (commissioner) ----------
// A team "plays this season" when it has a division. Teams set to "Not playing"
// get division = null (no schema change) — they drop out of standings, scoring,
// the Purge and the draft, but keep their PIN and can be brought back later.

// ----- AEW roster mode -----
// 'separate' (default, original behavior): each division has its own full copy of
// the AEW roster. 'shared': one AEW roster for the whole league — a wrestler can
// be on only one team anywhere. One division is always shared.
function isSharedRosterPool() {
  if (isSingleDivision()) return true;
  return data.rosterMode === 'shared';
}

// ----- Roster spots per team (chosen at Start New Season) -----
// Stored in settings 'roster_spots'. It is each team's base roster cap AND the number
// of draft rounds. Missing (the league before its first Start New Season) = 8, which
// is exactly the old hard-coded behavior.
const DEFAULT_ROSTER_SPOTS = 8;
const MAX_ROSTER_SPOTS = 30;
function parseRosterSpots(v) {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= MAX_ROSTER_SPOTS ? n : null;
}
function getSeasonRosterSpots() {
  return data.rosterSpots || DEFAULT_ROSTER_SPOTS;
}
function getDraftRounds() {
  return getSeasonRosterSpots();
}

/** Wrestlers already drafted that this division's draft must skip */
async function loadDraftTaken(division, divisionPicks) {
  const norm = (w) => String(w || '').toLowerCase().trim();
  if (!isSharedRosterPool()) return new Set((divisionPicks || []).map(p => norm(p.wrestler)));
  const { data: rows, error } = await window.supabaseClient.from('draft_picks').select('wrestler');
  if (error) throw new Error('Could not load other divisions\u2019 picks: ' + error.message);
  return new Set((rows || []).map(p => norm(p.wrestler)));
}

/** Division setup from a count + raw names (shared by the Divisions panel and Start New Season).
 *  Any number of divisions (1 to MAX_DIVISIONS). 1 division and 2 divisions map onto the
 *  original slugs (east / west), so they also work before the "any number of divisions"
 *  migration. 3+ divisions get a slug from each name (lowercase letters, digits, _; at
 *  most 40 characters), which needs that migration (the database check allows 1-64). */
const MAX_DIVISIONS = 50;
function parseDivisionCount(v) {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= MAX_DIVISIONS ? n : null;
}
function divisionSlugFromName(raw, i) {
  let slug = String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/g, '');
  if (!slug) slug = 'div' + (i + 1);
  if (slug === 'east_coast') slug = 'east';
  if (slug === 'west_coast') slug = 'west';
  return slug;
}
// keepSlugs (optional): the current division keys, reused by position for 3+ divisions so
// renaming a division in the Divisions panel keeps its teams (keys are what teams store).
function buildDivisionSetup(count, rawNames, keepSlugs) {
  count = parseDivisionCount(count);
  if (!count) return { error: 'Enter how many divisions (a whole number from 1 to ' + MAX_DIVISIONS + ').' };
  if (count === 1) return { setup: { count: 1, names: [{ slug: 'east', name: 'Overall' }] } };
  const names = [];
  for (let i = 0; i < count; i++) {
    const raw = String((rawNames || [])[i] || '').replace(/\s+/g, ' ').trim();
    if (!raw) return { error: 'Name every division.' };
    if (raw.length > 40) return { error: 'Division names can be at most 40 characters ("' + raw.slice(0, 20) + '\u2026").' };
    if (names.some(n => n.name.toLowerCase() === raw.toLowerCase())) return { error: 'Two divisions are both named "' + raw + '". Give each division its own name.' };
    let slug;
    if (count === 2) slug = i === 0 ? 'east' : 'west';
    else if (keepSlugs && keepSlugs[i] && /^[a-z0-9_]{1,64}$/.test(keepSlugs[i]) && !names.some(n => n.slug === keepSlugs[i])) slug = keepSlugs[i];
    else {
      const base = divisionSlugFromName(raw, i);
      slug = base;
      for (let k = 2; names.some(n => n.slug === slug); k++) slug = base.slice(0, 36) + '_' + k;
    }
    names.push({ slug, name: raw });
  }
  return { setup: { count, names } };
}

const DIVISION_MIGRATION_MSG = 'The database only allows the divisions East and West. ' +
  'To use 3 or more divisions, apply the "any number of divisions" migration (supabase/migrations/20261018200000_any_number_of_divisions.sql) first. Nothing was changed.';

function isDivisionCheckError(err) {
  return !!err && (err.code === '23514' || /division_check/i.test(String(err.message || '')));
}

/** Make sure a drafts row can exist for every division (also tells us if the DB allows the slug) */
async function ensureDivisionsAllowed(slugs) {
  const { data: rows, error } = await window.supabaseClient.from('drafts').select('division');
  if (error) return 'Could not check divisions: ' + error.message;
  const have = new Set((rows || []).map(r => r.division));
  for (const slug of slugs) {
    if (have.has(slug)) continue;
    const { error: insErr } = await window.supabaseClient.from('drafts').insert({ division: slug, status: 'idle' });
    if (insErr && isDivisionCheckError(insErr)) return DIVISION_MIGRATION_MSG;
    if (insErr && insErr.code !== '23505') return 'Could not set up division ' + slug + ': ' + insErr.message;
  }
  return null;
}

function renderNewSeasonDivisionForm() {
  const countEl = document.getElementById('nsn-div-count');
  const box = document.getElementById('nsn-div-names');
  const modeBox = document.getElementById('nsn-roster-mode-box');
  if (!countEl || !box) return;
  const count = Math.min(MAX_DIVISIONS, parseInt(countEl.value, 10) || 1);
  const existing = (getDivisionSetup().names || []).map(n => n.name);
  const prev = [...box.querySelectorAll('input')].map(i => i.value);
  box.innerHTML = count <= 1 ? '' : Array.from({ length: count }, (_, i) => {
    const val = String(prev[i] ?? existing[i] ?? '').replace(/"/g, '&quot;');
    return `<label class="block text-xs text-gray-400">Division ${i + 1} name
      <input id="nsn-div-name-${i}" type="text" value="${val}" placeholder="e.g. East Coast" class="mt-1 w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm text-white" /></label>`;
  }).join('');
  if (modeBox) modeBox.classList.toggle('hidden', count <= 1);
}

function fillNewSeasonForm() {
  const countEl = document.getElementById('nsn-div-count');
  if (!countEl || countEl.dataset.filled) return;
  countEl.dataset.filled = '1';
  countEl.value = String(getDivisionSetup().count || 2);
  const mode = data.rosterMode === 'shared' ? 'shared' : 'separate';
  const radio = document.querySelector(`input[name="nsn-roster-mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  renderNewSeasonDivisionForm();
}

async function draftBlocksLineupChange() {
  const { data: drafts, error } = await window.supabaseClient.from('drafts').select('division, status, order_locked, order_pins');
  if (error) return 'Could not check draft status: ' + error.message;
  const running = (drafts || []).find(d => d.status === 'active' || d.status === 'paused');
  if (running) return `${String(running.division).toUpperCase()} draft is ${running.status}. Wait until it is complete.`;
  return null;
}

async function archiveWrestlerPointsForNewSeason() {
  const sb = window.supabaseClient;
  const { data: rows, error } = await sb.from('wrestler_points').select('name, points');
  if (error) return { error: error.message };
  if (!(rows || []).some(r => Number(r.points))) return { skipped: true };
  const now = new Date().toISOString();
  const upd = rows.map(r => ({ name: r.name, prior_points: Number(r.points) || 0, points: 0, updated_at: now }));
  const { error: uErr } = await sb.from('wrestler_points').upsert(upd, { onConflict: 'name' });
  if (uErr) return { error: uErr.message + (String(uErr.message).includes('prior_points') ? ' (apply the prior_points migration first)' : '') };
  data.priorPoints = {}; data.wrestlerPoints = {};
  upd.forEach(r => { const k = r.name.toLowerCase().trim(); data.priorPoints[k] = r.prior_points; data.wrestlerPoints[k] = 0; });
  return { ok: true, saved: upd.length };
}

async function startNewSeason() {
  if (guardReadOnly('start a new season')) return;
  if (!isCommissioner()) return alert('Only the commissioner can start a new season.');
  const blocked = await draftBlocksLineupChange();
  if (blocked) return alert(blocked);
  const teams = Object.entries(data.users || {}).filter(([pin, u]) => pin !== 'doublej' && u && !u.readOnly);
  const purged = teams.filter(([, u]) => u.purged).map(([, u]) => u.name);

  // Step 1: divisions. Step 2: AEW roster mode (one division = always shared).
  const divCount = parseInt(document.getElementById('nsn-div-count')?.value, 10) || 1;
  const rawNames = Array.from({ length: divCount }, (_, i) => document.getElementById('nsn-div-name-' + i)?.value || '');
  const built = buildDivisionSetup(divCount, rawNames);
  if (built.error) return alert(built.error);
  const setup = built.setup;
  const slugs = setup.names.map(n => n.slug);
  let rosterMode = 'shared';
  if (setup.count > 1) {
    rosterMode = document.querySelector('input[name="nsn-roster-mode"]:checked')?.value || '';
    if (rosterMode !== 'shared' && rosterMode !== 'separate') return alert('Choose the AEW roster: one shared roster, or each division gets its own.');
  }
  const spotsRaw = (document.getElementById('nsn-roster-spots')?.value || '').trim();
  const spots = parseRosterSpots(spotsRaw);
  if (!spots) return alert('Enter how many roster spots each team gets (a whole number from 1 to ' + MAX_ROSTER_SPOTS + '). It is also the number of draft rounds.');

  // Step 4: champion of the season that is ending. Step 5: the new season's name.
  const outgoingName = getSeasonName();
  const champSel = document.getElementById('nsn-champion');
  const champPicked = !!(champSel && champSel.dataset && champSel.dataset.dirty);
  const lead = overallStandingsLeader();
  let champPin = champSel?.value || '';
  if (!champPicked) {
    // Not chosen by hand: use #1 in the Overall standings right now (standings may
    // have moved since the tab was opened). A tie for first needs a manual pick.
    if (lead && lead.tie) {
      try { fillNewSeasonChampionAndName(); } catch (e) {}
      return alert(lead.tied.join(' and ') + ' are tied for #1 in the Overall standings (' + lead.pts + ' pts). Choose the champion of ' + outgoingName + ' in step 4, or pick "Don\u2019t record a champion".');
    }
    if (lead) {
      if (champPin !== lead.pin) {
        champPin = lead.pin;
        if (champSel) champSel.value = lead.pin;
        const d = document.getElementById('nsn-champion-display');
        if (d && !(d.dataset && d.dataset.dirty)) d.value = championDisplayName(data.users[lead.pin]);
      }
    }
  }
  if (!champPin) return alert('Choose the champion of ' + outgoingName + ' (step 4), or pick "Don\u2019t record a champion".');
  const newSeasonName = cleanSeasonName(document.getElementById('nsn-season-name')?.value);
  if (!newSeasonName) return alert('Enter the new season\u2019s name (step 5), for example "' + suggestNextSeasonName(outgoingName, 0) + '".');
  if (newSeasonName.toLowerCase() === outgoingName.toLowerCase()) return alert('The new season name is the same as the current one (' + outgoingName + '). Enter the next season\u2019s name in step 5.');
  const fresh = await fetchPastChampionsFresh();
  if (fresh.error) return alert('Could not read Past Champions: ' + fresh.error + '\nNothing was changed.');
  const anyTeamPoints = teams.some(([pin]) => Number((data.points || {})[pin]));
  let champEntry = null;
  let champLine;
  let newPastChampions = null;
  if (champPin === '__none') {
    champLine = `\u2022 No champion is recorded for ${outgoingName}\n`;
  } else {
    const cu = data.users[champPin];
    if (!cu) return alert('That champion team no longer exists. Choose again in step 4.');
    const shown = String(document.getElementById('nsn-champion-display')?.value || '').replace(/\s+/g, ' ').trim() || championDisplayName(cu);
    const already = fresh.list.find(c => pastChampionLabel(c).toLowerCase() === outgoingName.toLowerCase());
    if (already) {
      champLine = `\u2022 ${outgoingName} is already in Past Champions (${already.name}), so nothing is added\n`;
    } else if (!anyTeamPoints) {
      champLine = `\u2022 Team standings are already all 0 (season looks already reset), so no champion is recorded for ${outgoingName}\n`;
    } else {
      const num = outgoingSeasonNumber(outgoingName, fresh.list);
      champEntry = normalizePastChampion({ season: num, name: shown, label: outgoingName });
      if (!champEntry) return alert('Enter the champion\u2019s name to show in Past Champions (step 4).');
      newPastChampions = fresh.list.concat([champEntry]).sort((a, b) => a.season - b.season);
      const pts = Number((data.points || {})[champPin]) || 0;
      champLine = `\u2022 ${outgoingName} CHAMPION: ${champEntry.name} (${cu.name}, ${pts} pts) is saved to Past Champions and keeps the \ud83d\udc51 crown\n` +
        (champPicked && lead && !lead.tie && lead.pin !== champPin ? `   \u26a0\ufe0f You picked a different team than #1 in the Overall standings, ${lead.name} (${lead.pts} pts)\n` : '');
    }
  }
  const divProblem = await ensureDivisionsAllowed(slugs);
  if (divProblem) return alert(divProblem);
  const moved = teams.filter(([, u]) => u.division && !slugs.includes(u.division));
  // Pool-size check (warning only; the Season Lineup is set after this step)
  const playing = teams.filter(([, u]) => u.division && slugs.includes(u.division) || (setup.count === 1 && u.division));
  const poolSize = (data.masterRoster || []).length;
  let poolWarn = '';
  if (rosterMode === 'shared') {
    const need = playing.length * spots;
    if (poolSize < need) poolWarn = `\n\u26a0\ufe0f Draft pool has ${poolSize} wrestlers but ${playing.length} teams \u00d7 ${spots} spots needs ${need} (one shared roster). Add wrestlers or lower the spots before the draft.\n`;
  } else {
    const per = {};
    playing.forEach(([, u]) => { per[u.division] = (per[u.division] || 0) + 1; });
    const biggest = Math.max(0, ...Object.values(per));
    if (poolSize < biggest * spots) poolWarn = `\n\u26a0\ufe0f Draft pool has ${poolSize} wrestlers but the biggest division needs ${biggest} teams \u00d7 ${spots} spots = ${biggest * spots}. Add wrestlers or lower the spots before the draft.\n`;
  }
  const anyPoints = Object.values(data.wrestlerPoints || {}).some(v => Number(v));

  if (!confirm('Start a NEW SEASON?\n\n' +
    champLine +
    `\u2022 Season name: ${outgoingName} \u2192 ${newSeasonName}\n` +
    `• Divisions: ${setup.count === 1 ? '1 (Overall only)' : setup.names.map(n => n.name).join(', ')}\n` +
    `• AEW roster: ${rosterMode === 'shared' ? 'ONE shared roster \u2014 each wrestler can be on only one team in the whole league' : 'each division gets its own full AEW roster'}\n` +
    (moved.length ? `• ${setup.count === 1 ? 'Moved into the one division' : 'Set to Not playing (their division is gone)'}: ${moved.map(([, u]) => u.name).join(', ')}\n` : '') +
    `• Un-purge every team${purged.length ? ' (' + purged.join(', ') + ')' : ''}\n` +
    `• Roster spots: ${spots} per team for every team (any Foreign Object extra spot ends). The draft will have ${spots} rounds.\n` +
    '• Team standings points and last-show change go to 0\n' +
    (anyPoints
      ? '• Each wrestler\u2019s season points are saved as their PRIOR-SEASON points (used to rank the draft pool), then season points start at 0\n'
      : '• Wrestler season points are already all 0, so the saved prior-season points are left as they are\n') +
    '• Last season\u2019s finished drafts are cleared (picks, order, lock) so a new Draft Fight can run\n' +
    '• All held Foreign Objects are removed, plus armed FO effects and the last Wheel Of Boom spin\n' +
    '• Open trade offers are cancelled (finished trade history stays)\n' +
    '• All waiver claims are cleared and the waiver deadline is removed\n\n' +
    'Rosters are NOT touched (the draft overwrites them). Next: set teams below, then schedule the draft and run the Draft Fight.' + poolWarn)) return;

  const sb = window.supabaseClient;
  const problems = [];
  // Save the season settings first, BEFORE standings are wiped: the ending season's
  // champion (Past Champions), the new season name, divisions, roster mode and roster
  // spots. One upsert statement = all saved or none.
  const settingRows = [
    { key: 'division_setup', value: JSON.stringify(setup) },
    { key: 'roster_mode', value: rosterMode },
    { key: 'roster_spots', value: String(spots) },
    { key: 'season_name', value: newSeasonName }
  ];
  if (newPastChampions) {
    settingRows.push({ key: 'past_champions', value: JSON.stringify(newPastChampions) });
    settingRows.push({ key: 'fantasy_champion', value: champPin });
  }
  const { error: sErr } = await sb.from('settings').upsert(settingRows);
  if (sErr) return alert('Could not save the season settings: ' + sErr.message + '\nNothing was changed.');
  data.seasonName = newSeasonName;
  if (newPastChampions) { data.pastChampions = newPastChampions; data.fantasyChampion = champPin; }
  try { applySeasonNameToPage(); } catch (e) {}
  ['nsn-season-name', 'nsn-champion', 'nsn-champion-display'].forEach(id => { const el = document.getElementById(id); if (el && el.dataset) delete el.dataset.dirty; });
  data.divisionSetup = setup;
  data.rosterMode = rosterMode;
  data.rosterSpots = spots;
  for (const [pin] of moved) {
    const { error: mErr } = await sb.from('teams').update({ division: setup.count === 1 ? slugs[0] : null }).eq('pin', pin);
    if (mErr) return alert(isDivisionCheckError(mErr) ? DIVISION_MIGRATION_MSG : 'Could not move team: ' + mErr.message);
  }

  const { error } = await sb.from('teams')
    .update({ purged: false, points: 0, last_delta: null, max_roster: spots })
    .neq('pin', ''); // all teams
  if (error) return alert('Could not reset teams: ' + error.message);

  // Wrestler points: last season's totals become prior-season points (draft pool
  // ranking), then the new season starts at 0. One upsert statement = all or nothing.
  // Skipped when every wrestler is already at 0 (e.g. pressed twice) so a second
  // press can't wipe the saved prior-season points.
  const archive = await archiveWrestlerPointsForNewSeason();
  if (archive.error) problems.push('wrestler points: ' + archive.error);

  // Season-level FO / trade / waiver state. History (fo_history, finished trades,
  // waiver_reports) stays. Autopick lists, trade blocks and the Purge date stay.
  const step = async (label, q) => { const { error: e } = await q; if (e) problems.push(label + ': ' + e.message); };
  await step('Foreign Objects', sb.from('foreign_objects').delete().gt('id', 0));
  await step('armed FO effects', sb.from('settings').delete().in('key', ['ppv_week_pin', 'waiver_disrupter_pin']));
  await step('Waiver Disrupter flags', sb.from('settings').delete().like('key', 'waiver_disrupter_%'));
  await step('Wheel Of Boom spin', sb.from('settings').delete().eq('key', 'wheel_live_spin'));
  await step('open trades', sb.from('trades').update({ status: 'cancelled', resolved_at: new Date().toISOString() })
    .in('status', ['pending', 'accepted_by_player', 'accepted']));
  await step('waiver claims', sb.from('claims').delete().neq('pin', ''));
  await step('waiver claim drops', sb.from('settings').delete().like('key', 'claim_drops_%'));
  await step('waiver deadline', sb.from('settings').delete().in('key', ['waiver_deadline', 'last_processed_deadline']));

  // Clear finished/stale drafts, but never one that is running (conditional on status)
  const { data: drafts } = await sb.from('drafts').select('division, status, current_pick');
  for (const d of drafts || []) {
    const { data: reset } = await sb.from('drafts').update({
      status: 'idle', order_pins: [], order_locked: false, current_pick: 0,
      started_at: null, scheduled_at: null, updated_at: new Date().toISOString()
    }).eq('division', d.division).or('status.is.null,status.in.(idle,complete)').select('division');
    if (reset && reset.length) await sb.from('draft_picks').delete().eq('division', d.division);
  }
  await loadAllData();
  renderCommissioner();
  try { renderStandings(); } catch (e) {}
  try { renderPastChampions(); renderPastChampionsEditor(true); } catch (e) {}
  alert((champEntry ? outgoingName + ' champion ' + champEntry.name + ' saved to Past Champions.\n' : '') +
    'Welcome to ' + newSeasonName + '. ' +
    'New season started. Now set who is playing and their divisions under Season Lineup, then schedule the draft.' +
    (problems.length ? '\n\nSome items could not be cleared:\n' + problems.join('\n') : ''));
}

function renderSeasonLineup() {
  const el = document.getElementById('season-lineup-list');
  if (!el) return;
  const divs = getLeagueDivisions();
  const opts = (cur) => divs.map(d => `<option value="${d}" ${cur === d ? 'selected' : ''}>${divisionLabel(d)}</option>`).join('') +
    `<option value="" ${!cur ? 'selected' : ''}>Not playing this season</option>`;
  const teams = Object.entries(data.users || {})
    .filter(([pin, u]) => pin !== 'doublej' && u && !u.readOnly)
    .sort((a, b) => String(a[1].division || 'zzz').localeCompare(String(b[1].division || 'zzz')) || String(a[1].name).localeCompare(String(b[1].name)));
  el.innerHTML = teams.map(([pin, u]) => `
    <div class="flex flex-wrap items-center gap-2 bg-black/40 rounded-lg px-3 py-2">
      <span class="flex-1 min-w-[8rem] font-medium">${u.name}${u.isCommissioner ? ' \u2B50' : ''}${u.purged ? ' <span class="text-[10px] text-red-400 border border-red-500/60 rounded px-1">PURGED</span>' : ''}</span>
      <select class="season-lineup-div bg-black border border-gray-700 rounded-lg px-2 py-1 text-sm" data-pin="${pin}">${opts(u.division ? String(u.division).toLowerCase() : '')}</select>
      ${!u.division && !u.isCommissioner ? `<button type="button" class="season-lineup-delete text-xs text-red-400 hover:text-red-300" data-pin="${pin}">Delete team</button>` : ''}
    </div>`).join('') || '<p class="text-gray-500 text-sm">No teams</p>';
  el.querySelectorAll('.season-lineup-delete').forEach(b => b.addEventListener('click', () => deleteLeagueTeam(b.dataset.pin)));
  const addDiv = document.getElementById('season-add-div');
  if (addDiv) addDiv.innerHTML = divs.map(d => `<option value="${d}">${divisionLabel(d)}</option>`).join('');
}

async function saveSeasonLineup() {
  if (guardReadOnly('change the season lineup')) return;
  if (!isCommissioner()) return alert('Only the commissioner can set teams.');
  const blocked = await draftBlocksLineupChange();
  if (blocked) return alert(blocked);
  const changes = [...document.querySelectorAll('.season-lineup-div')]
    .map(sel => ({ pin: sel.dataset.pin, division: sel.value || null }))
    .filter(c => (data.users[c.pin]?.division || null) !== c.division);
  if (!changes.length) return alert('No changes.');
  const { data: drafts } = await window.supabaseClient.from('drafts').select('division, status, order_locked, order_pins');
  const touched = new Set(changes.flatMap(c => [data.users[c.pin]?.division, c.division]).filter(Boolean));
  const locked = (drafts || []).filter(d => touched.has(d.division) && d.status === 'idle' && d.order_locked && (d.order_pins || []).length);
  if (locked.length) return alert(`${locked.map(d => d.division.toUpperCase()).join(', ')} draft order is already locked by the Draft Fight. Set teams BEFORE running the Draft Fight.`);
  if (!confirm('Save season lineup?\n\n' + changes.map(c => `${data.users[c.pin]?.name || c.pin}: ${c.division ? divisionLabel(c.division) : 'Not playing'}`).join('\n'))) return;
  for (const c of changes) {
    const { error } = await window.supabaseClient.from('teams').update({ division: c.division }).eq('pin', c.pin);
    if (error) return alert(isDivisionCheckError(error) ? DIVISION_MIGRATION_MSG : 'Could not update ' + (data.users[c.pin]?.name || c.pin) + ': ' + error.message);
  }
  await loadAllData();
  renderCommissioner();
  try { renderStandings(); } catch (e) {}
  alert('Season lineup saved.');
}

async function addLeagueTeam() {
  if (guardReadOnly('add a team')) return;
  if (!isCommissioner()) return alert('Only the commissioner can add teams.');
  const name = (document.getElementById('season-add-name')?.value || '').trim();
  const pin = (document.getElementById('season-add-pin')?.value || '').trim().toLowerCase();
  const division = document.getElementById('season-add-div')?.value || null;
  if (!name) return alert('Enter the owner name.');
  if (!pin || pin.length < 4 || pin.length > 10 || !/^[a-z0-9]+$/.test(pin)) return alert('PIN must be ' + PIN_RULE_TEXT);
  const blocked = await draftBlocksLineupChange();
  if (blocked) return alert(blocked);
  if (!confirm(`Add ${name} (${division ? divisionLabel(division) : 'no division'}) with PIN "${pin}"?\n\nGive them the PIN privately — they can change it under My Team.`)) return;
  const token = getSessionToken();
  if (!token) return alert('Your login has expired. Log out and log in again.');
  const { data: res, error } = await window.supabaseClient.rpc('add_league_team', {
    p_token: token, p_name: name, p_pin: pin, p_division: division, p_max_roster: getSeasonRosterSpots()
  });
  if (error) return alert(isAuthRpcMissing(error) ? LOGIN_RPC_MISSING_MSG : 'Could not add team: ' + error.message);
  if (!res || !res.ok) return alert(res && res.code === 'division_check' ? DIVISION_MIGRATION_MSG : 'Could not add team: ' + pinProblemText(res, 'unknown error'));
  document.getElementById('season-add-name').value = '';
  document.getElementById('season-add-pin').value = '';
  await loadAllData();
  renderCommissioner();
  alert(name + ' added.');
}

function fillResetPinSelect() {
  const sel = document.getElementById('reset-pin-team');
  if (!sel) return;
  const cur = sel.value;
  const teams = Object.entries(data.users || {})
    .filter(([pin, u]) => pin !== 'doublej' && u && !u.readOnly)
    .sort((a, b) => String(a[1].name).localeCompare(String(b[1].name)));
  sel.innerHTML = '<option value="">Choose a team\u2026</option>' +
    teams.map(([pin, u]) => `<option value="${escHtml(pin)}">${escHtml(u.name)}</option>`).join('');
  if (cur) sel.value = cur;
}

async function commishResetPin() {
  if (guardReadOnly('reset a PIN')) return;
  if (!isCommissioner()) return alert('Only the commissioner can reset PINs.');
  const team = document.getElementById('reset-pin-team')?.value || '';
  const inp = document.getElementById('reset-pin-new');
  const pin = (inp?.value || '').trim().toLowerCase();
  const msg = document.getElementById('reset-pin-msg');
  const say = (t, cls) => { if (msg) { msg.textContent = t; msg.className = 'text-sm mt-2 ' + cls; } };
  if (!team) return say('Choose a team.', 'text-red-400');
  if (!pin || pin.length < 4 || pin.length > 10 || !/^[a-z0-9]+$/.test(pin)) return say('PIN must be ' + PIN_RULE_TEXT, 'text-red-400');
  const name = data.users[team]?.name || team;
  if (!confirm(`Set a new PIN for ${name}?\n\nTheir old PIN stops working and they are logged out everywhere. Give them the new PIN privately; they can change it under My Team.`)) return;
  const token = getSessionToken();
  if (!token) return say('Your login has expired. Log out and log in again.', 'text-red-400');
  const { data: res, error } = await window.supabaseClient.rpc('commish_set_team_pin', { p_token: token, p_team: team, p_new_pin: pin });
  if (error) return say(isAuthRpcMissing(error) ? LOGIN_RPC_MISSING_MSG : 'Could not reset: ' + error.message, 'text-red-400');
  if (!res || !res.ok) return say(pinProblemText(res, 'Could not reset the PIN.'), 'text-red-400');
  if (inp) inp.value = '';
  say('New PIN set for ' + name + '.', 'text-emerald-400');
}

async function deleteLeagueTeam(pin) {
  if (guardReadOnly('delete a team')) return;
  if (!isCommissioner()) return;
  const u = data.users[pin];
  if (!u || u.division || u.isCommissioner) return alert('Set the team to "Not playing" first.');
  if (!confirm(`DELETE ${u.name} from the league permanently?\n\nTheir PIN stops working and their waiver claims / Foreign Objects are deleted. "Not playing" already keeps them out of this season — only delete if they are gone for good.`)) return;
  const token = getSessionToken();
  if (!token) return alert('Your login has expired. Log out and log in again.');
  const { data: res, error } = await window.supabaseClient.rpc('delete_league_team', { p_token: token, p_team: pin });
  if (error) return alert(isAuthRpcMissing(error) ? LOGIN_RPC_MISSING_MSG : 'Could not delete: ' + error.message);
  if (!res || !res.ok) return alert('Could not delete: ' + ((res && res.message) || 'unknown error'));
  await loadAllData();
  renderCommissioner();
}

async function loadCalendarEvents() {
  data.calendarEvents = [];
  try {
    const { data: rows, error } = await window.supabaseClient
      .from('calendar_events')
      .select('*')
      .order('event_date', { ascending: true, nullsFirst: false });
    if (error) {
      console.warn('calendar_events', error);
      return;
    }
    data.calendarEvents = (rows || []).map(r => ({
      ...r,
      event_type: normalizeEventType(r.event_type)
    }));
  } catch (e) {
    console.warn(e);
  }
}

async function addCalendarEvent(ev) {
  if (isReadOnlyViewer()) throw new Error('View only');
  const dayOfWeek = (ev.day_of_week != null && ev.day_of_week !== '' && !Number.isNaN(Number(ev.day_of_week)))
    ? Number(ev.day_of_week)
    : null;
  const { data: inserted, error } = await window.supabaseClient.rpc('add_calendar_event', {
    p_token: getSessionToken() || '',
    p_name: (ev.name || '').trim(),
    p_event_type: normalizeEventType(ev.event_type || 'other'),
    p_event_date: ev.event_date || null,
    p_notes: ev.notes || null,
    p_day_of_week: dayOfWeek
  });
  if (error) throw error;
  if (inserted) {
    data.calendarEvents = data.calendarEvents || [];
    data.calendarEvents.push(inserted);
  } else {
    await loadCalendarEvents();
  }
}

async function updateCalendarEvent(id, ev) {
  if (isReadOnlyViewer()) throw new Error('View only');
  if (!id) throw new Error('Missing event id');
  const { data: updated, error } = await window.supabaseClient.rpc('update_calendar_event', {
    p_token: getSessionToken() || '',
    p_id: id,
    p_name: (ev.name || '').trim(),
    p_event_type: normalizeEventType(ev.event_type || 'other'),
    p_event_date: ev.event_date || null,
    p_notes: ev.notes || null
  });
  if (error) throw error;
  if (!updated) throw new Error('Update failed — event not found. Clear the form and Add as new.');
  const i = (data.calendarEvents || []).findIndex(e => String(e.id) === String(id));
  if (i >= 0) data.calendarEvents[i] = updated;
  else await loadCalendarEvents();
}

async function deleteCalendarEvent(id) {
  if (isReadOnlyViewer()) return;
  const { error } = await window.supabaseClient.rpc('delete_calendar_event', {
    p_token: getSessionToken() || '',
    p_id: id
  });
  if (error) throw error;
  data.calendarEvents = (data.calendarEvents || []).filter(e => e.id !== id);
}

function clearCalEventForm() {
  const idEl = document.getElementById('cal-ev-id');
  if (idEl) idEl.value = '';
  const name = document.getElementById('cal-ev-name');
  if (name) name.value = '';
  const notes = document.getElementById('cal-ev-notes');
  if (notes) notes.value = '';
  const btn = document.getElementById('cal-ev-add');
  if (btn) btn.textContent = 'Add Event';
  document.getElementById('cal-ev-cancel')?.classList.add('hidden');
}

function fillCalEventForm(ev) {
  if (!ev) return;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val == null ? '' : String(val);
  };
  set('cal-ev-id', ev.id || '');
  set('cal-ev-name', ev.name || '');
  set('cal-ev-type', ev.event_type || 'other');
  set('cal-ev-freq', ev.frequency || 'once');
  if (ev.day_of_week != null && ev.day_of_week !== '') set('cal-ev-day', ev.day_of_week);
  set('cal-ev-date', ev.event_date || '');
  set('cal-ev-notes', ev.notes || '');
  const btn = document.getElementById('cal-ev-add');
  if (btn) btn.textContent = 'Save Changes';
  document.getElementById('cal-ev-cancel')?.classList.remove('hidden');
  // Highlight the form so Devin sees it filled
  const nameEl = document.getElementById('cal-ev-name');
  if (nameEl) {
    nameEl.focus();
    nameEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    nameEl.classList.add('ring-2', 'ring-aew-gold');
    setTimeout(() => nameEl.classList.remove('ring-2', 'ring-aew-gold'), 1500);
  }
}

function renderSeasonDatesBanner() {
  const el = document.getElementById('season-dates-banner');
  if (!el) return;
  if (!data.seasonStart && !data.seasonEnd) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const fmt = (s) => {
    if (!s) return '—';
    const d = new Date(s + 'T12:00:00');
    return isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };
  el.innerHTML = `<span class="text-aew-gold font-semibold">Season</span> ${fmt(data.seasonStart)} → ${fmt(data.seasonEnd)}`;
  el.classList.remove('hidden');
}

/** Today's date in Eastern time as YYYY-MM-DD (AEW shows air on Eastern dates). */
function calendarTodayET() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch (e) {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
}

/** True if the show happened before today (ET). A show stays visible all through its show day
 *  and drops off the Calendar the next day. Undated events are kept. */
function isPastCalendarShow(ev, todayET) {
  const d = String((ev && ev.event_date) || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return d < (todayET || calendarTodayET());
}

/** Shows that belong on the Calendar page: today and future only. */
function upcomingCalendarEvents() {
  const todayET = calendarTodayET();
  return (data.calendarEvents || []).filter(ev => !isPastCalendarShow(ev, todayET));
}

function renderCalendar() {
  renderSeasonDatesBanner();
  const weekly = [];
  const specials = [];
  const ppvs = [];
  const other = [];

  // Past shows are hidden here even before the nightly database cleanup runs.
  upcomingCalendarEvents().forEach(ev => {
    const t = normalizeEventType(ev.event_type);
    ev.event_type = t;
    if (t === 'weekly_tv') weekly.push(ev);
    else if (t === 'special_tv') specials.push(ev);
    else if (t === 'ppv') ppvs.push(ev);
    else other.push(ev);
  });

  const byDate = (a, b) => String(a.event_date || '').localeCompare(String(b.event_date || ''));
  weekly.sort(byDate);
  specials.sort(byDate);
  ppvs.sort(byDate);

  const formatEvDate = (ev) => {
    if (!ev.event_date) return null;
    const d = new Date(String(ev.event_date).slice(0, 10) + 'T12:00:00');
    if (isNaN(d.getTime())) return String(ev.event_date);
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  };

  const card = (ev) => {
    const dateStr = formatEvDate(ev);
    return `
    <div class="bg-aew-card rounded-xl border border-gray-800 px-4 py-3">
      <div class="font-semibold">${ev.name || 'Untitled'}</div>
      <div class="text-sm mt-1 ${dateStr ? 'text-white' : 'text-red-400'}">${dateStr || 'No date set — edit in Commissioner'}</div>
      <div class="text-xs text-gray-400 mt-0.5">${CAL_TYPES[ev.event_type] || ev.event_type}</div>
      ${ev.notes ? `<div class="text-xs text-gray-500 mt-1">${ev.notes}</div>` : ''}
    </div>`;
  };

  const fill = (id, list) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = list.length
      ? list.map(card).join('')
      : '<p class="text-gray-500 text-sm">None yet</p>';
  };

  fill('cal-weekly', weekly);
  fill('cal-specials', specials);
  fill('cal-ppv', ppvs);
  fill('cal-upcoming', ppvs); // legacy id
  fill('cal-other', other);
}

function renderCalendarAdmin() {
  const start = document.getElementById('season-start-date');
  const end = document.getElementById('season-end-date');
  if (start) start.value = data.seasonStart || '';
  if (end) end.value = data.seasonEnd || '';
  const pd = document.getElementById('purge-date');
  const pt = document.getElementById('purge-time');
  const pn = document.getElementById('purge-notes');
  if (pd) pd.value = data.nextPurgeDate || '';
  if (pn) pn.value = data.purgeNotes || '';
  if (pt) {
    if (data.nextPurgeAt && data.nextPurgeAt.includes('T')) {
      const part = data.nextPurgeAt.split('T')[1] || '';
      pt.value = part.slice(0, 5);
    } else {
      pt.value = '';
    }
  }

  const list = document.getElementById('cal-ev-admin-list');
  if (!list) return;
  const events = data.calendarEvents || [];
  if (!events.length) {
    list.innerHTML = '<p class="text-gray-500">No events yet</p>';
    return;
  }
  list.innerHTML = events.map(ev => {
    const extra = ev.event_date || '';
    const noteBit = ev.notes ? ` · ${ev.notes}` : '';
    return `<div class="flex justify-between gap-2 items-center bg-black/40 rounded-lg px-3 py-2">
      <div class="min-w-0">
        <div class="font-medium truncate">${ev.name}</div>
        <div class="text-xs text-gray-500">${CAL_TYPES[ev.event_type] || ev.event_type}${ev.event_date ? ' · ' + ev.event_date : ' · <span class="text-red-400">no date</span>'}${noteBit}</div>
      </div>
      <div class="flex gap-2 flex-shrink-0">
        <button type="button" data-cal-edit="${ev.id}" class="text-aew-gold text-sm" title="Edit">✏️</button>
        <button type="button" data-cal-del="${ev.id}" class="text-red-400 text-xs">Delete</button>
      </div>
    </div>`;
  }).join('');
  list.querySelectorAll('[data-cal-edit]').forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.getAttribute('data-cal-edit') || btn.dataset.calEdit;
      const ev = (data.calendarEvents || []).find(x => String(x.id) === String(id));
      if (!ev) {
        alert('Could not load that event for editing. Try Refresh, then click the pencil again.');
        console.warn('cal edit miss', id, data.calendarEvents);
        return;
      }
      fillCalEventForm(ev);
    };
  });
  list.querySelectorAll('[data-cal-del]').forEach(btn => {
    btn.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!confirm('Delete this event?')) return;
      const id = btn.getAttribute('data-cal-del') || btn.dataset.calDel;
      await deleteCalendarEvent(id);
      clearCalEventForm();
      renderCalendarAdmin();
      renderCalendar();
    };
  });
}


async function renameWrestlerEverywhere(fromName, toName) {
  if (isReadOnlyViewer()) return { ok: false, error: 'View only' };
  fromName = (fromName || '').trim();
  toName = (toName || '').trim();
  if (!fromName || !toName) return { ok: false, error: 'Both names required' };
  if (fromName.toLowerCase() === toName.toLowerCase() && fromName !== toName) {
    // case-only change still ok
  } else if (fromName.toLowerCase() === toName.toLowerCase()) {
    return { ok: false, error: 'Names are the same' };
  }

  const sb = window.supabaseClient;
  const fromLower = fromName.toLowerCase();

  // master_roster: delete old, insert new
  await sb.from('master_roster').delete().ilike('name', fromName);
  // also try exact
  const { data: masterRows } = await sb.from('master_roster').select('name');
  for (const r of masterRows || []) {
    if (r.name.toLowerCase() === fromLower) {
      await sb.from('master_roster').delete().eq('name', r.name);
    }
  }
  const exists = (masterRows || []).some(r => r.name.toLowerCase() === toName.toLowerCase());
  if (!exists) {
    await sb.from('master_roster').insert({ name: toName });
  }

  // teams rosters
  const { data: teams } = await sb.from('teams').select('pin, roster');
  for (const t of teams || []) {
    const roster = t.roster || [];
    let changed = false;
    const next = roster.map(w => {
      if ((w || '').toLowerCase() === fromLower) {
        changed = true;
        return toName;
      }
      return w;
    });
    if (changed) {
      await sb.from('teams').update({ roster: next }).eq('pin', t.pin);
      if (data.users[t.pin]) data.users[t.pin].roster = next;
    }
  }

  // wrestler_points
  const { data: pts } = await sb.from('wrestler_points').select('name, points, prior_points');
  let fromPts = null;
  for (const r of pts || []) {
    if (r.name.toLowerCase() === fromLower) fromPts = r;
  }
  if (fromPts) {
    const toExists = (pts || []).find(r => r.name.toLowerCase() === toName.toLowerCase());
    if (toExists) {
      // merge points into target, delete old
      const merged = Math.max(Number(toExists.points) || 0, Number(fromPts.points) || 0);
      await sb.from('wrestler_points').update({ points: merged }).eq('name', toExists.name);
      await sb.from('wrestler_points').delete().eq('name', fromPts.name);
    } else {
      await sb.from('wrestler_points').update({ name: toName }).eq('name', fromPts.name);
    }
  }

  // portraits
  try {
    const { data: ports } = await sb.from('wrestler_portraits').select('name, image_url');
    for (const r of ports || []) {
      if (r.name.toLowerCase() === fromLower) {
        await sb.from('wrestler_portraits').delete().eq('name', r.name);
        await sb.from('wrestler_portraits').upsert({ name: toName, image_url: r.image_url });
      }
    }
  } catch (e) {}

  // draft picks
  try {
    const { data: picks } = await sb.from('draft_picks').select('id, wrestler');
    for (const p of picks || []) {
      if ((p.wrestler || '').toLowerCase() === fromLower) {
        await sb.from('draft_picks').update({ wrestler: toName }).eq('id', p.id);
      }
    }
  } catch (e) {}

  // claims ranked lists
  try {
    const { data: claims } = await sb.from('claims').select('*');
    for (const c of claims || []) {
      let ranked = c.ranked || [];
      let changed = false;
      ranked = ranked.map(w => {
        if ((w || '').toLowerCase() === fromLower) { changed = true; return toName; }
        return w;
      });
      let drop = c.drop;
      if (drop && drop.toLowerCase() === fromLower) { drop = toName; changed = true; }
      if (changed) await sb.from('claims').update({ ranked, drop }).eq('pin', c.pin);
      if (Array.isArray(c.pairs)) {
        let pc = false;
        const pairs = c.pairs.map(x => {
          const y = { ...x };
          if ((y.add || '').toLowerCase() === fromLower) { y.add = toName; pc = true; }
          if (y.drop && y.drop.toLowerCase() === fromLower) { y.drop = toName; pc = true; }
          return y;
        });
        if (pc) await sb.from('claims').update({ pairs }).eq('pin', c.pin);
      }
    }
  } catch (e) {}

  // refresh local master roster
  data.masterRoster = (data.masterRoster || [])
    .map(w => w.toLowerCase() === fromLower ? toName : w)
    .filter((w, i, arr) => arr.findIndex(x => x.toLowerCase() === w.toLowerCase()) === i);
  if (!data.masterRoster.some(w => w.toLowerCase() === toName.toLowerCase())) {
    data.masterRoster.push(toName);
    data.masterRoster.sort((a, b) => a.localeCompare(b));
  }
  await loadWrestlerPoints();
  await loadPortraits();
  return { ok: true };
}

async function deleteWrestlerEverywhere(name) {
  if (isReadOnlyViewer()) return { ok: false, error: 'View only' };
  name = (name || '').trim();
  if (!name) return { ok: false, error: 'Name required' };
  const sb = window.supabaseClient;
  const lower = name.toLowerCase();

  // master
  const { data: masterRows } = await sb.from('master_roster').select('name');
  for (const r of masterRows || []) {
    if (r.name.toLowerCase() === lower) await sb.from('master_roster').delete().eq('name', r.name);
  }

  // teams
  const { data: teams } = await sb.from('teams').select('pin, roster');
  for (const t of teams || []) {
    const roster = t.roster || [];
    const next = roster.filter(w => (w || '').toLowerCase() !== lower);
    if (next.length !== roster.length) {
      await sb.from('teams').update({ roster: next }).eq('pin', t.pin);
      if (data.users[t.pin]) data.users[t.pin].roster = next;
    }
  }

  // points
  const { data: pts } = await sb.from('wrestler_points').select('name');
  for (const r of pts || []) {
    if (r.name.toLowerCase() === lower) await sb.from('wrestler_points').delete().eq('name', r.name);
  }

  // portraits
  try {
    const { data: ports } = await sb.from('wrestler_portraits').select('name');
    for (const r of ports || []) {
      if (r.name.toLowerCase() === lower) await sb.from('wrestler_portraits').delete().eq('name', r.name);
    }
  } catch (e) {}

  // claims
  try {
    const { data: claims } = await sb.from('claims').select('*');
    for (const c of claims || []) {
      let ranked = (c.ranked || []).filter(w => (w || '').toLowerCase() !== lower);
      let drop = c.drop && c.drop.toLowerCase() === lower ? null : c.drop;
      if (ranked.length !== (c.ranked || []).length || drop !== c.drop) {
        await sb.from('claims').update({ ranked, drop }).eq('pin', c.pin);
      }
      if (Array.isArray(c.pairs)) {
        const pairs = c.pairs.filter(x => (x.add || '').toLowerCase() !== lower).map(x => (x.drop && x.drop.toLowerCase() === lower) ? { ...x, drop: null } : x);
        if (JSON.stringify(pairs) !== JSON.stringify(c.pairs)) await sb.from('claims').update({ pairs }).eq('pin', c.pin);
      }
    }
  } catch (e) {}

  data.masterRoster = (data.masterRoster || []).filter(w => w.toLowerCase() !== lower);
  if (data.wrestlerPoints) delete data.wrestlerPoints[lower];
  if (data.portraits) delete data.portraits[lower];
  return { ok: true };
}

function fillWrestlerNameList() {
  const dl = document.getElementById('wrestler-name-list');
  if (!dl) return;
  const names = new Set(data.masterRoster || []);
  Object.values(data.users || {}).forEach(u => (u.roster || []).forEach(w => names.add(w)));
  dl.innerHTML = [...names].sort((a, b) => a.localeCompare(b)).map(n => `<option value="${n.replace(/"/g, '&quot;')}"></option>`).join('');
}


async function loadTradeBlocks() {
  data.tradeBlocks = {}; // pin -> [wrestler names]
  try {
    const { data: rows, error } = await window.supabaseClient.from('trade_blocks').select('pin, wrestlers');
    if (error) {
      console.warn('trade_blocks', error);
      return;
    }
    (rows || []).forEach(r => {
      data.tradeBlocks[r.pin] = r.wrestlers || [];
    });
  } catch (e) {
    console.warn(e);
  }
}

function isOnTradeBlock(pin, wrestler) {
  const list = data.tradeBlocks?.[pin] || [];
  return list.some(w => (w || '').toLowerCase() === (wrestler || '').toLowerCase());
}

async function saveTradeBlock(pin, wrestlers) {
  if (isReadOnlyViewer()) throw new Error('View only');
  const { error } = await window.supabaseClient.rpc('save_trade_block', {
    p_token: getSessionToken() || '',
    p_wrestlers: wrestlers || []
  });
  if (error) throw error;
  data.tradeBlocks = data.tradeBlocks || {};
  data.tradeBlocks[pin] = wrestlers || [];
}

async function toggleTradeBlock(wrestler) {
  if (guardReadOnly('change trade block')) return;
  if (!currentUser) return;
  const list = [...(data.tradeBlocks?.[currentUser] || [])];
  const i = list.findIndex(w => w.toLowerCase() === wrestler.toLowerCase());
  if (i >= 0) list.splice(i, 1);
  else list.push(wrestler);
  await saveTradeBlock(currentUser, list);
}

let currentUser = null;
let claimRanked = [];
let claimDrops = []; // parallel to claimRanked — drop for that priority;
let wheelRotation = 0;
let isSpinning = false;

// ---------- Supabase helpers ----------
async function loadAllData() {
  const sb = window.supabaseClient;
  if (!sb) {
    console.error('Supabase client not ready');
    return;
  }

  // Teams
  const { data: teams, error: teamsErr } = await sb.from('teams').select('*');
  if (teamsErr) {
    console.error('Error loading teams:', teamsErr);
    alert('Could not load league data. Check Supabase connection.');
    return;
  }

  data.users = {};
  data.points = {};
  (teams || []).forEach(t => {
    const pinKey = String(t.pin || '').trim().toLowerCase();
    if (!pinKey) return;
    data.users[pinKey] = {
      name: t.name,
      teamName: (t.team_name || '').trim() || null,
      division: t.division,
      isCommissioner: t.is_commissioner,
      maxRoster: t.max_roster || 8,
      roster: t.roster || [],
      lastDelta: (t.last_delta === null || t.last_delta === undefined) ? null : t.last_delta,
      purged: !!t.purged
    };
    data.points[pinKey] = t.points || 0;
  });

  // Read-only observer PIN (view everything, change nothing)
  data.users['doublej'] = {
    name: 'Double J',
    division: null,
    isCommissioner: false,
    readOnly: true,
    maxRoster: 0,
    roster: [],
    lastDelta: null
  };

  // Master roster
  const { data: master } = await sb.from('master_roster').select('name');
  data.masterRoster = (master || []).map(r => r.name).sort((a,b) => a.localeCompare(b));

  // Claims
  const { data: claims } = await sb.from('claims').select('*');
  data.claims = {};
  (claims || []).forEach(c => {
    data.claims[c.pin] = {
      ranked: c.ranked || [],
      drop: c.drop || null,
      drops: c.drops || (c.drop ? [c.drop] : []),
      pairs: Array.isArray(c.pairs) ? c.pairs : null,
      submittedAt: c.submitted_at
    };
  });
  // Merge drops from settings (for DBs that lack claims.drop column)
  try {
    const { data: dropRows } = await sb.from('settings').select('key, value').like('key', 'claim_drops_%');
    (dropRows || []).forEach(row => {
      const pin = String(row.key || '').replace(/^claim_drops_/, '');
      if (!pin || !data.claims[pin]) return;
      let parsed = row.value;
      try { parsed = typeof parsed === 'string' ? JSON.parse(parsed) : parsed; } catch (_) {}
      if (parsed && typeof parsed === 'object') {
        if (parsed.drop) data.claims[pin].drop = parsed.drop;
        if (Array.isArray(parsed.drops)) data.claims[pin].drops = parsed.drops;
      }
    });
  } catch (e) { console.warn('claim drops load', e); }

  // Foreign objects
  const { data: fos } = await sb.from('foreign_objects').select('*');
  data.foreignObjects = {};
  (fos || []).forEach(fo => {
    if (!data.foreignObjects[fo.pin]) data.foreignObjects[fo.pin] = [];
    data.foreignObjects[fo.pin].push({
      id: fo.fo_type,
      name: FO_TYPES[fo.fo_type]?.name || fo.fo_type,
      banked: fo.banked,
      awardedAt: fo.awarded_at
    });
  });

  // Settings (waiver deadline)
  const { data: settings } = await sb.from('settings').select('*');
  const deadlineRow = (settings || []).find(s => s.key === 'waiver_deadline');
  data.waiverDeadline = deadlineRow ? deadlineRow.value : null;
  const modeRow = (settings || []).find(s => s.key === 'roster_mode');
  data.rosterMode = modeRow && modeRow.value === 'shared' ? 'shared' : 'separate';
  const spotsRow = (settings || []).find(s => s.key === 'roster_spots');
  data.rosterSpots = spotsRow ? parseRosterSpots(spotsRow.value) : null;
  try {
    document.querySelectorAll('[data-roster-spots]').forEach(el => { el.textContent = String(getSeasonRosterSpots()); });
    document.querySelectorAll('[data-roster-spots-bonus]').forEach(el => { el.textContent = String(getSeasonRosterSpots() + 1); });
  } catch (e) {}
  const seasonNameRow = (settings || []).find(s => s.key === 'season_name');
  data.seasonName = seasonNameRow ? (cleanSeasonName(seasonNameRow.value) || null) : null;
  const pastChampRow = (settings || []).find(s => s.key === 'past_champions');
  data.pastChampions = pastChampRow ? parsePastChampions(pastChampRow.value) : null;
  if (pastChampRow && !data.pastChampions) console.warn('past_champions setting could not be read; showing the built-in list');
  try { applySeasonNameToPage(); } catch (e) {}
  data.divisionSetup = null;
  const divRow = (settings || []).find(s => s.key === 'division_setup');
  if (divRow && divRow.value) {
    try { data.divisionSetup = JSON.parse(divRow.value); } catch (e) { data.divisionSetup = null; }
  }

  console.log('Live data loaded from Supabase');
  await loadTrades();
  await loadChampions();
  await loadWrestlerPoints();
  await loadPortraits();
  await loadFantasyChampion();
  await loadSeasonDates();
  await loadCalendarEvents();
  await loadTradeBlocks();
  await updateDraftScheduleBanner();
  try { await checkAndRunScheduledPurge(); } catch (e) { console.warn('auto purge', e); }
  // pending alerts checked in enterApp
}

async function saveTeamPoints(pin, points, lastDelta) {
  if (isReadOnlyViewer()) throw new Error('View only');
  const payload = { points };
  if (lastDelta !== undefined) payload.last_delta = lastDelta;
  const { error } = await window.supabaseClient.from('teams').update(payload).eq('pin', pin);
  if (error && lastDelta !== undefined) {
    // Column may not exist yet — still save points
    await window.supabaseClient.from('teams').update({ points }).eq('pin', pin);
  }
  data.points[pin] = points;
  if (lastDelta !== undefined && data.users[pin]) data.users[pin].lastDelta = lastDelta;
}

async function saveTeamRoster(pin, roster, maxRoster) {
  const payload = { roster };
  if (maxRoster !== undefined) payload.max_roster = maxRoster;
  await window.supabaseClient.from('teams').update(payload).eq('pin', pin);
  if (data.users[pin]) {
    data.users[pin].roster = roster;
    if (maxRoster !== undefined) data.users[pin].maxRoster = maxRoster;
  }
}

async function saveClaim(pin, ranked, drop = null, drops = null) {
  const dropPrimary = drop || (Array.isArray(drops) && drops[0]) || null;
  const dropsArr = Array.isArray(drops) && drops.length ? drops : (dropPrimary ? [dropPrimary] : []);
  const submitted_at = new Date().toISOString();
  const sb = window.supabaseClient;

  // Try full schema (drop + drops columns). Fall back if table was created without them.
  const attempts = [
    { pin, ranked, drop: dropPrimary, drops: dropsArr, submitted_at },
    { pin, ranked, drop: dropPrimary, submitted_at },
    { pin, ranked, submitted_at }
  ];
  let lastErr = null;
  let saved = false;
  for (const payload of attempts) {
    const { error } = await sb.from('claims').upsert(payload, { onConflict: 'pin' });
    if (!error) { saved = true; break; }
    lastErr = error;
    const msg = String(error.message || error.details || error || '').toLowerCase();
    // only continue fallback on missing-column style errors
    if (!msg.includes('schema cache') && !msg.includes('column') && !msg.includes('drops') && !msg.includes("'drop'")) {
      throw error;
    }
  }
  if (!saved) throw lastErr || new Error('Could not save claim');

  // Always persist drops in settings so process works even without claims.drop column
  try {
    await sb.from('settings').upsert({
      key: 'claim_drops_' + pin,
      value: JSON.stringify({ drop: dropPrimary, drops: dropsArr })
    });
  } catch (e) {
    console.warn('claim drops settings', e);
  }

  data.claims[pin] = {
    ranked,
    drop: dropPrimary,
    drops: dropsArr,
    submittedAt: submitted_at
  };
}

async function clearClaim(pin) {
  await window.supabaseClient.from('claims').delete().eq('pin', pin);
  try {
    await window.supabaseClient.from('settings').delete().eq('key', 'claim_drops_' + pin);
  } catch (_) {}
  delete data.claims[pin];
}


function prettyWrestlerName(raw) {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const key = t.toLowerCase();
  const SPECIAL = {
    'mjf': 'MJF', 'pac': 'PAC', 'ar fox': 'AR Fox', 'thekla': 'Thekla',
    'hangman page': 'Hangman Page', 'adam page': 'Hangman Page',
    'mercedes mone': 'Mercedes Mone', "kyle o'reilly": "Kyle O'Reilly",
    'kyle orielly': "Kyle O'Reilly", 'kommander': 'Komander', 'komander': 'Komander',
    'zack sabre jr': 'Zack Sabre Jr', 'will ospreay': 'Will Ospreay',
    'francesco akira': 'Francesco Akira', 'henare': 'HENARE', 'mistico': 'Mistico',
    'ilja dragunov': 'Ilja Dragunov', 'vertvixen': 'VertVixen', 'viva van': 'Viva Van',
    'drilla maloney': 'Drilla Maloney', 'tommaso ciampa': 'Tommaso Ciampa',
    'kofi kingston': 'Kofi', 'kofi': 'Kofi', 'jd drake': 'JD Drake',
    'el phantasmo': 'El Phantasmo', 'el clon': 'El Clon',
    'mascara dorada': 'Mascara Dorada', 'starlight kid': 'Starlight Kid'
  };
  if (SPECIAL[key]) return SPECIAL[key];
  return t.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/O'Reilly/i, "O'Reilly");
}

async function saveMasterRoster(names) {
  const cleaned = [...new Set((names || []).map(prettyWrestlerName).filter(Boolean))];
  if (cleaned.length < 8) {
    throw new Error('Refusing to save — list has ' + cleaned.length + ' names. That would wipe the roster. Use Add wrestler for 1–2 names.');
  }
  const existing = data.masterRoster || [];
  if (cleaned.length < existing.length - 5) {
    const ok = confirm('This will REPLACE the current ' + existing.length + ' wrestlers with ' + cleaned.length + '. Continue?');
    if (!ok) throw new Error('Cancelled');
  }
  await window.supabaseClient.from('master_roster').delete().neq('id', 0);
  const rows = cleaned.map(name => ({ name }));
  await window.supabaseClient.from('master_roster').insert(rows);
  data.masterRoster = cleaned;
}

async function addMasterWrestler(name) {
  const { error } = await window.supabaseClient.from('master_roster').insert({ name });
  if (!error) {
    data.masterRoster.push(name);
    data.masterRoster.sort((a,b) => a.localeCompare(b));
  }
  return !error;
}

async function setWaiverDeadline(iso) {
  await window.supabaseClient.from('settings').upsert({ key: 'waiver_deadline', value: iso });
  data.waiverDeadline = iso;
}

// ---------- Auth ----------
// Logins go through the login_with_pin() database function. The browser only keeps
// its own opaque session token (localStorage), never anyone's PIN. The read-only
// viewer (doublej) has no session and no rights.
const SESSION_KEY = 'aew_session_v1';
const VIEWER_KEY = 'aew_viewer_v1';
const LEGACY_PIN_KEY = 'aew_current_pin'; // pre-session logins: cleared, owner logs in once
const LOGIN_RPC_MISSING_MSG = 'Login is being updated. Wait a minute, then hard-refresh the page and try again.';

function getSessionToken() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return (s && typeof s.token === 'string' && s.token) || null;
  } catch (e) { return null; }
}
function saveSession(token, team) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ token, team }));
  localStorage.removeItem(VIEWER_KEY);
  localStorage.removeItem(LEGACY_PIN_KEY);
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(VIEWER_KEY);
  localStorage.removeItem(LEGACY_PIN_KEY);
}
function isAuthRpcMissing(err) {
  if (!err) return false;
  const msg = String(err.message || '') + ' ' + String(err.details || '');
  return err.code === 'PGRST202' || err.code === '42883' || err.status === 404 || /could not find the function/i.test(msg);
}

// Returns { ok, error?, pinIsTeamId? }. Sets currentUser on success.
async function loginWithPin(pin) {
  pin = String(pin || '').trim().toLowerCase();
  if (!pin || pin.length > 10 || !/^[a-z0-9]+$/.test(pin)) {
    return { ok: false, error: 'PIN must be 1-10 letters or numbers only' };
  }
  const { data: res, error } = await window.supabaseClient.rpc('login_with_pin', { p_pin: pin });
  if (error) return { ok: false, error: isAuthRpcMissing(error) ? LOGIN_RPC_MISSING_MSG : 'Login failed: ' + (error.message || error) };
  if (!res || !res.ok) return { ok: false, error: (res && res.message) || 'Wrong PIN.' };
  if (res.viewer) {
    clearSession();
    localStorage.setItem(VIEWER_KEY, '1');
    currentUser = 'doublej';
    return { ok: true, viewer: true };
  }
  const team = String(res.team || '').trim().toLowerCase();
  if (!team || !res.token) return { ok: false, error: 'Login failed. Try again.' };
  saveSession(res.token, team);
  currentUser = team;
  return { ok: true, pinIsTeamId: !!res.pin_is_team_id };
}

// Page load: restore the login from the saved session token. Returns true when logged in.
async function restoreSession() {
  if (localStorage.getItem(LEGACY_PIN_KEY)) localStorage.removeItem(LEGACY_PIN_KEY); // old-style login: log in again once
  if (localStorage.getItem(VIEWER_KEY) === '1') { currentUser = 'doublej'; return true; }
  const token = getSessionToken();
  if (!token) return false;
  const { data: res, error } = await window.supabaseClient.rpc('session_info', { p_token: token });
  if (error) { console.warn('session check failed', error.message || error); return false; } // keep token: may be a network blip
  if (!res || !res.ok || !res.team) { clearSession(); return false; }
  currentUser = String(res.team).trim().toLowerCase();
  return true;
}

function logout() {
  const token = getSessionToken();
  if (token) { try { window.supabaseClient.rpc('logout_session', { p_token: token }).then(() => {}, () => {}); } catch (e) {} }
  currentUser = null;
  clearSession();
  document.getElementById('app').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('pin-input').value = '';
}

function isReadOnlyViewer() {
  return !!(currentUser && (currentUser === 'doublej' || data.users[currentUser]?.readOnly));
}

/** True commissioner — can make changes */
function isCommissioner() {
  return !!(currentUser && data.users[currentUser]?.isCommissioner && !isReadOnlyViewer());
}

/** Can open Commissioner / Broadcast tabs (commish or read-only observer) */
function canViewCommissionerTools() {
  return isCommissioner() || isReadOnlyViewer();
}


function applyReadOnlyMode() {
  if (!isReadOnlyViewer()) return;
  // Disable buttons / inputs that change data (keep navigation working)
  const root = document.getElementById('app');
  if (!root) return;
  root.querySelectorAll('button, input, select, textarea').forEach(el => {
    // keep nav + logout + refresh + tab switches
    if (el.classList.contains('nav-btn')) return;
    if (el.id === 'logout-btn' || el.id === 'refresh-btn' || el.id === 'soft-refresh-btn') return;
    if (el.closest && el.closest('nav')) return;
    const id = el.id || '';
    if (id === 'pin-input' || id === 'login-btn') return;
    // allow opening tabs
    if (el.dataset && el.dataset.tab) return;
    if (el.type === 'button' && (el.id || '').includes('tx-tab')) return;
    el.disabled = true;
    el.classList.add('opacity-60', 'cursor-not-allowed');
  });
  // Banner
  let bar = document.getElementById('readonly-banner');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'readonly-banner';
    bar.className = 'bg-yellow-900/40 border-b border-yellow-700 text-yellow-200 text-center text-sm py-2 px-3';
    bar.textContent = 'View-only mode — you can see everything but cannot make changes.';
    const app = document.getElementById('app');
    if (app && app.firstChild) app.insertBefore(bar, app.firstChild);
    else if (app) app.prepend(bar);
  }
}

function guardReadOnly(actionLabel) {
  if (!isReadOnlyViewer()) return false;
  alert('View only — this PIN cannot ' + (actionLabel || 'make changes') + '.');
  return true;
}

// ---------- UI ----------

/** Display name on standings / lists (custom team name or owner name) */
function teamDisplayName(pin) {
  const u = data.users[pin];
  if (!u) return pin;
  return (u.teamName || u.name || pin);
}

/** Owner identity for hover tooltip */
function teamOwnerLabel(pin) {
  const u = data.users[pin];
  if (!u) return pin;
  return u.name || pin;
}

function teamNameHtml(pin, extraClass = '') {
  const display = teamDisplayName(pin);
  const owner = teamOwnerLabel(pin);
  const title = owner !== display
    ? ('Owner: ' + owner)
    : ('Owner: ' + owner);
  return `<span class="${extraClass}" title="${title.replace(/"/g, '&quot;')}">${display}</span>`;
}

async function saveTeamName(pin, teamName) {
  if (typeof isReadOnlyViewer === 'function' && isReadOnlyViewer()) {
    alert('View only');
    return { ok: false };
  }
  teamName = (teamName || '').trim();
  if (teamName.length > 40) {
    alert('Team name max 40 characters');
    return { ok: false };
  }
  // Empty = clear custom name (fall back to owner name) — always allowed
  if (teamName) {
    const lower = teamName.toLowerCase();
    const conflict = Object.entries(data.users).find(([p, u]) => {
      if (p === pin) return false;
      if (!u || u.readOnly) return false;
      const theirCustom = (u.teamName || '').trim().toLowerCase();
      const theirOwner = (u.name || '').trim().toLowerCase();
      if (theirCustom && theirCustom === lower) return true;
      if (theirOwner === lower) return true;
      return false;
    });
    if (conflict) {
      const who = data.users[conflict[0]]?.name || conflict[0];
      alert('That team name is already taken (used by ' + who + '). Pick a different name.');
      return { ok: false, error: 'duplicate' };
    }
  }
  const { error } = await window.supabaseClient.from('teams').update({
    team_name: teamName || null
  }).eq('pin', pin);
  if (error) {
    alert('Could not save team name: ' + error.message + '\nRun the team_name SQL if needed.');
    return { ok: false, error };
  }
  if (data.users[pin]) data.users[pin].teamName = teamName || null;
  return { ok: true };
}

function showTab(tabId) {
  // Soft refresh data when switching tabs (except first paint)
  if (currentUser) softRefresh(false);
  if (!document.getElementById('tab-' + tabId)) tabId = 'standings';
  try { localStorage.setItem('aew_current_tab', tabId); } catch (e) {}
  document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nav-btn').forEach(el => el.classList.remove('active'));
  document.getElementById(`tab-${tabId}`).classList.remove('hidden');
  document.querySelector(`[data-tab="${tabId}"]`)?.classList.add('active');

  if (tabId === 'standings') renderStandings();
  if (tabId === 'calendar') renderCalendar();
  if (tabId === 'myteam') renderMyTeam();
  if (tabId === 'transactions') { renderWaiver(); }
  if (tabId === 'draft') { renderDraft(); heartbeatDraftPresence(); }
  if (tabId === 'broadcast') { renderBroadcastTab(); }
  if (tabId === 'past-champions') { renderPastChampions(); }
  if (tabId === 'rules') renderScoringTable();
  if (tabId === 'commissioner') renderCommissioner();
}


const DIV_COLORS = ['text-blue-400','text-orange-400','text-purple-400','text-emerald-400','text-pink-400','text-cyan-400','text-yellow-400','text-red-400'];
const DIV_BADGE = ['text-blue-400 border-blue-500/40','text-orange-400 border-orange-500/40','text-purple-400 border-purple-500/40','text-emerald-400 border-emerald-500/40','text-pink-400 border-pink-500/40','text-cyan-400 border-cyan-500/40','text-yellow-400 border-yellow-500/40','text-red-400 border-red-500/40'];

function defaultDivisionSetup() {
  const slugs = [...new Set(Object.values(data.users || {}).map(u => u && u.division).filter(Boolean))];
  if (slugs.includes('east') && slugs.includes('west')) {
    return { count: 2, names: [{ slug: 'east', name: 'East Coast' }, { slug: 'west', name: 'West Coast' }] };
  }
  if (slugs.length === 1) return { count: 1, names: [{ slug: slugs[0], name: 'Overall' }] };
  if (slugs.length > 1) return { count: slugs.length, names: slugs.sort().map(s => ({ slug: s, name: divisionLabel(s) })) };
  return { count: 2, names: [{ slug: 'east', name: 'East Coast' }, { slug: 'west', name: 'West Coast' }] };
}

function getDivisionSetup() {
  const s = data.divisionSetup;
  if (s && Number(s.count) >= 1) return s;
  return defaultDivisionSetup();
}

function isSingleDivision() {
  return Number(getDivisionSetup().count) === 1;
}

function divisionLabel(slug) {
  if (!slug) return '';
  const s = String(slug).toLowerCase();
  const setup = data.divisionSetup;
  if (setup && Array.isArray(setup.names)) {
    const hit = setup.names.find(n => String(n.slug).toLowerCase() === s);
    if (hit && hit.name) return hit.name;
  }
  if (s === 'east') return 'East Coast';
  if (s === 'west') return 'West Coast';
  if (s === 'league') return 'Overall';
  return String(slug).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function divisionColor(slug) {
  const names = getDivisionSetup().names || [];
  const i = Math.max(0, names.findIndex(n => String(n.slug).toLowerCase() === String(slug || '').toLowerCase()));
  return DIV_COLORS[i % DIV_COLORS.length];
}

function divisionBadgeClass(slug) {
  const names = getDivisionSetup().names || [];
  const i = Math.max(0, names.findIndex(n => String(n.slug).toLowerCase() === String(slug || '').toLowerCase()));
  return DIV_BADGE[i % DIV_BADGE.length];
}

function fillDivisionSetupForm() {
  const countEl = document.getElementById('div-setup-count');
  if (!countEl) return;
  const setup = getDivisionSetup();
  countEl.value = String(setup.count || 2);
  renderDivisionSetupNames();
}

function renderDivisionSetupNames() {
  const count = Math.min(MAX_DIVISIONS, parseInt(document.getElementById('div-setup-count')?.value, 10) || 1);
  const box = document.getElementById('div-setup-names');
  const hint = document.getElementById('div-setup-hint');
  if (!box) return;
  if (count <= 1) {
    box.innerHTML = '';
    if (hint) hint.textContent = 'One division. Standings stay under Overall. No division name.';
    return;
  }
  if (hint) hint.textContent = 'Name every division. Those names are the boards above Overall.';
  const existing = (getDivisionSetup().names || []).map(n => n.name);
  const prev = [...box.querySelectorAll('input')].map(i => i.value);
  box.innerHTML = Array.from({ length: count }, (_, i) => {
    const val = String(prev[i] ?? existing[i] ?? '').replace(/"/g, '&quot;');
    return `<label class="block text-xs text-gray-400">Division ${i + 1} name
      <input id="div-setup-name-${i}" type="text" value="${val}" placeholder="e.g. East Coast" class="mt-1 w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm text-white" />
    </label>`;
  }).join('');
}

async function saveDivisionSetup() {
  if (typeof guardReadOnly === 'function' && guardReadOnly('change divisions')) return;
  const msg = document.getElementById('div-setup-msg');
  const count = parseInt(document.getElementById('div-setup-count')?.value, 10) || 1;
  // Same number of divisions as now = a rename: keep each division's key so its teams stay put.
  const cur = data.divisionSetup && Array.isArray(data.divisionSetup.names) ? data.divisionSetup.names : [];
  const keep = cur.length === count && count >= 3 ? cur.map(n => n.slug) : null;
  const built = buildDivisionSetup(count, Array.from({ length: count }, (_, i) => document.getElementById('div-setup-name-' + i)?.value || ''), keep);
  if (built.error) {
    if (msg) { msg.textContent = built.error; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  const setup = built.setup;
  const problem = await ensureDivisionsAllowed(setup.names.map(n => n.slug));
  if (problem) {
    if (msg) { msg.textContent = problem; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  const { error } = await window.supabaseClient.from('settings').upsert({
    key: 'division_setup',
    value: JSON.stringify(setup)
  });
  if (error) {
    if (msg) { msg.textContent = 'Could not save: ' + error.message; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  data.divisionSetup = setup;
  if (count === 1) {
    for (const [pin, u] of Object.entries(data.users || {})) {
      if (!u || u.readOnly || pin === 'doublej' || !u.division) continue;
      const { error: tErr } = await window.supabaseClient.from('teams').update({ division: setup.names[0].slug }).eq('pin', pin);
      if (!tErr) u.division = setup.names[0].slug;
    }
  }
  if (msg) { msg.textContent = count === 1 ? 'Saved. Standings are Overall only.' : 'Saved. Division boards will use those names.'; msg.className = 'text-sm mt-2 text-emerald-400'; }
  renderStandings();
  try { renderLeagueRosters(); } catch (e) {}
}

function renderStandings() {

  try { paintCommishTradeNotice(); } catch (e) {}
  // Upcoming purge notice
  const notice = document.getElementById('purge-standings-notice');
  if (notice) {
    if (data.nextPurgeAt || data.nextPurgeDate) {
      const d = new Date(data.nextPurgeAt || (data.nextPurgeDate + 'T12:00:00'));
      const label = isNaN(d.getTime())
        ? (data.nextPurgeAt || data.nextPurgeDate)
        : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
      notice.innerHTML = `<span class="text-red-400 font-bold">PURGE</span> <strong>${label}</strong>${data.purgeNotes ? ' — ' + data.purgeNotes : ''}. Last place in each division is removed; rosters go to free agency.`;
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
      notice.innerHTML = '';
    }
  }

  const rankSort = (a, b) => {
    if (!!a.purged !== !!b.purged) return a.purged ? 1 : -1; // purged at bottom
    return b.points - a.points;
  };
  const setup = getDivisionSetup();
  const single = Number(setup.count) === 1;
  const named = setup.names || [];

  const renderList = (list, containerId) => {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = list.map((t, i) => {
      const delta = data.users[t.pin]?.lastDelta;
      // null/undefined = no show recorded yet → hide; 0 = scored zero → red 0; >0 green; <0 red
      let deltaHtml = '';
      if (delta === 0) {
        deltaHtml = `<span class="text-red-400 text-sm font-semibold ml-2">0</span>`;
      } else if (typeof delta === 'number' && delta > 0) {
        deltaHtml = `<span class="text-emerald-400 text-sm font-semibold ml-2">+${delta}</span>`;
      } else if (typeof delta === 'number' && delta < 0) {
        deltaHtml = `<span class="text-red-400 text-sm font-semibold ml-2">${delta}</span>`;
      }
      return `
      <div class="standing-row">
        <div class="flex items-center gap-3 min-w-0">
          <span class="text-gray-500 w-5 text-right flex-shrink-0">${i + 1}</span>
          <span class="min-w-0">
            <span class="font-semibold truncate inline-block max-w-full ${t.purged ? 'line-through text-red-400/80' : ''}" title="Owner: ${teamOwnerLabel(t.pin)}">${teamDisplayName(t.pin)}</span>
            ${teamDisplayName(t.pin) !== teamOwnerLabel(t.pin) ? `<span class="block text-[10px] text-gray-500 truncate" title="Owner: ${teamOwnerLabel(t.pin)}">${teamOwnerLabel(t.pin)}</span>` : ''}
          </span>${t.purged ? '<span class="text-[10px] font-bold uppercase tracking-wide text-red-500 border border-red-500/60 rounded px-1.5 py-0.5 ml-1.5 flex-shrink-0">PURGED</span>' : ''}${t.purged ? '' : champCrown(t.pin)}
          ${t.maxRoster > getSeasonRosterSpots() ? '<span class="text-xs bg-emerald-900 text-emerald-300 px-1.5 py-0.5 rounded flex-shrink-0">' + t.maxRoster + '</span>' : ''}
        </div>
        <div class="flex items-center gap-1 flex-shrink-0 ml-2">
          <span class="font-bold text-lg">${t.points}</span>
          ${deltaHtml}
        </div>
      </div>`;
    }).join('');
  };

  const grid = document.getElementById('division-standings-grid');
  if (grid) {
    if (single) {
      grid.classList.add('hidden');
      grid.innerHTML = '';
    } else {
      grid.classList.remove('hidden');
      grid.classList.toggle('lg:grid-cols-3', named.length >= 3);
      grid.innerHTML = named.map((d, i) => `
        <div>
          <div class="flex items-center justify-between mb-3">
            <h2 class="text-xl font-bold ${DIV_COLORS[i % DIV_COLORS.length]}">${d.name}</h2>
            <span class="text-xs text-gray-500">Division board</span>
          </div>
          <div id="standings-div-${d.slug}" class="space-y-2"></div>
        </div>`).join('');
      named.forEach(d => {
        const list = Object.entries(data.users)
          .filter(([_, u]) => u.division === d.slug)
          .map(([pin, u]) => ({ pin, name: u.name, points: data.points[pin] || 0, maxRoster: u.maxRoster, lastDelta: u.lastDelta, purged: !!u.purged }))
          .sort(rankSort);
        renderList(list, 'standings-div-' + d.slug);
      });
    }
  }

  const overall = Object.entries(data.users)
    .filter(([_, u]) => u.division && !u.readOnly)
    .map(([pin, u]) => ({ pin, name: u.name, points: data.points[pin] || 0, maxRoster: u.maxRoster, lastDelta: u.lastDelta, purged: !!u.purged, division: u.division }))
    .sort(rankSort);
  const sub = document.getElementById('overall-standings-sub');
  const note = document.getElementById('overall-standings-note');
  if (sub) sub.textContent = single ? 'One division' : 'All divisions combined';
  if (note) note.textContent = single
    ? 'Highest total points leads the league.'
    : 'Highest total points across every division. Division boards above still decide each coast.';
  const overallEl = document.getElementById('overall-standings');
  if (overallEl) {
    overallEl.innerHTML = overall.map((t, i) => {
      const delta = data.users[t.pin]?.lastDelta;
      let deltaHtml = '';
      if (delta === 0) {
        deltaHtml = `<span class="text-red-400 text-sm font-semibold ml-2">0</span>`;
      } else if (typeof delta === 'number' && delta > 0) {
        deltaHtml = `<span class="text-emerald-400 text-sm font-semibold ml-2">+${delta}</span>`;
      } else if (typeof delta === 'number' && delta < 0) {
        deltaHtml = `<span class="text-red-400 text-sm font-semibold ml-2">${delta}</span>`;
      }
      const badge = single ? '' : `<span class="text-[10px] font-bold uppercase tracking-wide border rounded px-1.5 py-0.5 flex-shrink-0 ${divisionBadgeClass(t.division)}">${divisionLabel(t.division)}</span>`;
      return `
      <div class="standing-row">
        <div class="flex items-center gap-3 min-w-0">
          <span class="text-gray-500 w-5 text-right flex-shrink-0">${i + 1}</span>
          <span class="min-w-0">
            <span class="font-semibold truncate inline-block max-w-full ${t.purged ? 'line-through text-red-400/80' : ''}" title="Owner: ${teamOwnerLabel(t.pin)}">${teamDisplayName(t.pin)}</span>
            ${teamDisplayName(t.pin) !== teamOwnerLabel(t.pin) ? `<span class="block text-[10px] text-gray-500 truncate" title="Owner: ${teamOwnerLabel(t.pin)}">${teamOwnerLabel(t.pin)}</span>` : ''}
          </span>
          ${badge}
          ${t.purged ? '<span class="text-[10px] font-bold uppercase tracking-wide text-red-500 border border-red-500/60 rounded px-1.5 py-0.5 flex-shrink-0">PURGED</span>' : ''}${t.purged ? '' : champCrown(t.pin)}
          ${t.maxRoster > getSeasonRosterSpots() ? '<span class="text-xs bg-emerald-900 text-emerald-300 px-1.5 py-0.5 rounded flex-shrink-0">' + t.maxRoster + '</span>' : ''}
        </div>
        <div class="flex items-center gap-1 flex-shrink-0 ml-2">
          <span class="font-bold text-lg">${t.points}</span>
          ${deltaHtml}
        </div>
      </div>`;
    }).join('') || '<p class="text-gray-500 text-sm">No teams yet</p>';
  }
}

function renderMyTeam() {
  const u = data.users[currentUser];
  const el = document.getElementById('my-team-content');
  if (!u) return;

  if (isReadOnlyViewer()) {
    el.innerHTML = `<div class="text-center py-12 text-gray-400">
      <p class="text-lg font-semibold text-white mb-2">View-only access</p>
      <p class="text-sm">You can browse Standings, Calendar, League Rosters, Draft, Commissioner tools, and more — but you cannot change anything.</p>
    </div>`;
    return;
  }

  if (u.isCommissioner && !u.division) {
    el.innerHTML = `<div class="text-center py-12 text-gray-500"><p>Commissioner view</p></div>`;
    return;
  }

  const pts = data.points[currentUser] || 0;
  const roster = (u.roster || []).slice().sort((a, b) => getWrestlerPts(b) - getWrestlerPts(a) || a.localeCompare(b));

  const shown = teamDisplayName(currentUser);
  el.innerHTML = `
    <div class="flex items-center justify-between mb-6 gap-4 flex-wrap">
      <div class="min-w-0">
        <h2 class="text-2xl font-bold truncate" title="Owner: ${teamOwnerLabel(currentUser)}">${shown}${champCrown(currentUser)}</h2>
        <p class="text-gray-400 text-sm">${isSingleDivision() ? 'Overall' : divisionLabel(u.division)} • Roster ${roster.length}/${u.maxRoster}</p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <label class="text-xs text-gray-500">Team name</label>
          <input id="my-team-name-input" type="text" maxlength="40" value="${(u.teamName || '').replace(/"/g, '&quot;')}" placeholder="${(u.name || '').replace(/"/g, '&quot;')}" class="bg-black border border-gray-700 rounded-lg px-3 py-1.5 text-sm w-48" />
          <button type="button" id="my-team-name-save" class="bg-aew-gold text-black font-bold text-xs px-3 py-1.5 rounded-lg">Save</button>
          <span id="my-team-name-msg" class="text-xs text-gray-500">Everyone can hover a team name to see the owner</span>
        </div>
      </div>
      <div class="text-right">
        <div class="text-3xl font-black text-aew-gold">${pts}</div>
        <div class="text-xs text-gray-500">Total Points</div>
      </div>
    </div>
    <div class="bg-aew-card rounded-xl border border-gray-800 p-4">
      <h3 class="font-semibold mb-3">Current Roster</h3>
      ${roster.length === 0
        ? '<p class="text-gray-500 text-sm">No wrestlers yet.</p>'
        : `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${roster.map(w => {
        const label = championLabel(w);
        const gold = label ? 'text-aew-gold font-semibold' : '';
        const badge = label ? `<span class="ml-1.5 text-[10px] bg-aew-gold/20 text-aew-gold px-1.5 py-0.5 rounded">${label}</span>` : '';
        const pts = getWrestlerPts(w);
        const onBlock = isOnTradeBlock(currentUser, w);
        return `<div class="bg-black/50 rounded-lg px-3 py-2 text-sm ${gold} flex items-center gap-2 relative">
          ${portraitHtml(w, 'h-28 w-28')}
          <span class="flex items-center flex-1 min-w-0 truncate">${w}${badge}</span>
          <span class="text-gray-400 font-mono text-xs flex-shrink-0">${pts}</span>
          <button type="button" data-trade-block="${w.replace(/"/g, '&quot;')}" class="text-xs px-2 py-1 rounded border ${onBlock ? 'border-emerald-500 text-emerald-400' : 'border-gray-600 text-gray-400'} hover:border-gray-400 flex-shrink-0" title="Trade block">${onBlock ? '🤝 On block' : 'Trade block'}</button>
        </div>`;
      }).join('')}
          </div>`}
    </div>
  `;
}

function getAvailableWrestlers(division = null) {
  if (!division && currentUser && data.users[currentUser]) {
    division = data.users[currentUser].division;
  }

  let list;
  if (isSharedRosterPool()) {
    // One AEW roster: anyone on any team is taken
    const taken = new Set();
    Object.values(data.users).forEach(u => {
      if (u && !u.readOnly) (u.roster || []).forEach(w => taken.add(w.toLowerCase().trim()));
    });
    list = data.masterRoster.filter(w => !taken.has(w.toLowerCase().trim()));
  } else if (!division) {
    list = data.masterRoster.slice();
  } else {
    // Case-insensitive set of taken names in this division
    const taken = new Set();
    Object.values(data.users).forEach(u => {
      if (u.division === division) {
        (u.roster || []).forEach(w => taken.add(w.toLowerCase().trim()));
      }
    });
    list = data.masterRoster.filter(w => !taken.has(w.toLowerCase().trim()));
  }

  // Sort highest points first, then name
  return list.sort((a, b) => {
    const pb = getWrestlerPts(b);
    const pa = getWrestlerPts(a);
    if (pb !== pa) return pb - pa;
    return a.localeCompare(b);
  });
}

// ---------- Real waiver claims (ranked add/drop pairs, saved on the server) ----------
// waiverClaims = [{ add, drop }] in priority order. drop '' / null = open roster spot.
let waiverClaims = [];
let waiverClaimsOwner = null;   // which team the in-memory list belongs to
let waiverClaimsDirty = false;  // unsaved local edits (don't overwrite while saving)
let waiverSaveChain = Promise.resolve();

function waiverEsc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function waiverKey(n) { return String(n || '').toLowerCase().trim(); }

function waiverPairsFromSaved(c) {
  if (!c) return [];
  if (Array.isArray(c.pairs)) return c.pairs.map(p => ({ add: p.add, drop: p.drop || '' })).filter(p => p.add);
  // Old-format claim saved before the rebuild: pair by position.
  const ranked = c.ranked || [];
  const drops = Array.isArray(c.drops) ? c.drops : [];
  return ranked.map((w, i) => ({ add: w, drop: drops.length === ranked.length ? (drops[i] || '') : (ranked.length === 1 ? (drops[0] || c.drop || '') : '') }));
}

function waiverOpenSpots() {
  const u = data.users[currentUser];
  if (!u) return 0;
  return Math.max(0, (u.maxRoster || 8) - (u.roster || []).length);
}

function renderWaiver() {
  updateWaiverNextRun();
  loadWaiverSchedule();
  const container = document.getElementById('available-wrestlers');
  if (!container) return;
  if (waiverClaimsOwner !== currentUser) { waiverClaimsOwner = currentUser; waiverClaimsDirty = false; }
  if (!waiverClaimsDirty) waiverClaims = waiverPairsFromSaved(data.claims[currentUser]);

  const available = getAvailableWrestlers();
  if (available.length === 0) {
    container.innerHTML = '<p class="text-gray-500 text-sm p-4 text-center">No available wrestlers (upload master roster first)</p>';
  } else {
    container.innerHTML = available.map(w => {
      const pts = getWrestlerPts(w);
      const on = waiverClaims.some(c => waiverKey(c.add) === waiverKey(w));
      return '<div class="wrestler-chip px-2 py-2 rounded-lg text-sm border ' + (on ? 'border-aew-gold/60 opacity-60' : 'border-transparent hover:border-gray-600') + ' flex items-center gap-2 cursor-pointer" data-name="' + waiverEsc(w) + '">' +
        portraitHtml(w, 'h-24 w-24') +
        '<span class="flex-1 truncate">' + waiverEsc(w) + '</span>' +
        (on ? '<span class="text-aew-gold text-xs flex-shrink-0">Claimed</span>' : '') +
        '<span class="text-gray-500 font-mono text-xs flex-shrink-0">' + pts + '</span>' +
      '</div>';
    }).join('');
    container.querySelectorAll('.wrestler-chip').forEach(el => {
      el.addEventListener('click', () => {
        if (!currentUser || isReadOnlyViewer()) return;
        const name = el.dataset.name;
        if (waiverClaims.some(c => waiverKey(c.add) === waiverKey(name))) return;
        if (waiverClaims.length >= 20) { alert('You can have up to 20 claims.'); return; }
        // Default drop: open spot if the team has room, otherwise pick from roster.
        waiverClaims.push({ add: name, drop: '' });
        waiverClaimsDirty = true;
        renderClaimList();
        renderWaiverAvailableMarks();
        saveWaiverClaims();
      });
    });
  }
  renderClaimList();
  renderWaiverFOStatus();
  renderWaiverReportsPublic();
}

function renderWaiverAvailableMarks() {
  document.querySelectorAll('#available-wrestlers .wrestler-chip').forEach(el => {
    const on = waiverClaims.some(c => waiverKey(c.add) === waiverKey(el.dataset.name));
    el.classList.toggle('border-aew-gold/60', on);
    el.classList.toggle('opacity-60', on);
    el.classList.toggle('border-transparent', !on);
  });
}

function renderClaimList() {
  const el = document.getElementById('claim-list');
  if (!el) return;
  const u = data.users[currentUser] || {};
  const roster = u.roster || [];
  const open = waiverOpenSpots();
  const rc = document.getElementById('claim-roster-count');
  if (rc) rc.textContent = currentUser && !isReadOnlyViewer() ? '(roster ' + roster.length + '/' + (u.maxRoster || 8) + (open ? ', ' + open + ' open spot' + (open === 1 ? '' : 's') : '') + ')' : '';

  if (!waiverClaims.length) {
    el.innerHTML = '<p class="text-sm text-gray-500 text-center py-6">No claims yet. Tap wrestlers on the left to add them in priority order.</p>';
    return;
  }
  el.innerHTML = waiverClaims.map((c, i) => {
    const opts = ['<option value=""' + (c.drop ? '' : ' selected') + '>None (open roster spot)' + (open ? '' : ' — roster full') + '</option>']
      .concat(roster.map(r => '<option value="' + waiverEsc(r) + '"' + (waiverKey(r) === waiverKey(c.drop) ? ' selected' : '') + '>Drop ' + waiverEsc(r) + '</option>'));
    const missingDrop = c.drop && !roster.some(r => waiverKey(r) === waiverKey(c.drop));
    if (missingDrop) opts.push('<option value="' + waiverEsc(c.drop) + '" selected>Drop ' + waiverEsc(c.drop) + ' (not on roster)</option>');
    return '<div class="claim-item py-2 border-b border-gray-800" data-idx="' + i + '">' +
      '<div class="flex items-center justify-between gap-2">' +
        '<div class="flex items-center gap-2 min-w-0">' +
          '<span class="text-aew-gold font-bold text-sm w-7 flex-shrink-0">#' + (i + 1) + '</span>' +
          portraitHtml(c.add, 'h-12 w-12') +
          '<span class="truncate font-medium">Add ' + waiverEsc(c.add) + '</span>' +
        '</div>' +
        '<div class="flex items-center gap-1 flex-shrink-0">' +
          '<button type="button" class="move-claim px-2 py-1 text-xs bg-gray-800 rounded disabled:opacity-30" data-idx="' + i + '" data-dir="-1" ' + (i === 0 ? 'disabled' : '') + '>&uarr;</button>' +
          '<button type="button" class="move-claim px-2 py-1 text-xs bg-gray-800 rounded disabled:opacity-30" data-idx="' + i + '" data-dir="1" ' + (i === waiverClaims.length - 1 ? 'disabled' : '') + '>&darr;</button>' +
          '<button type="button" class="remove-claim text-red-400 text-xs font-bold px-2 py-1 border border-red-800 rounded" data-idx="' + i + '" title="Remove this claim">&#10005;</button>' +
        '</div>' +
      '</div>' +
      '<div class="mt-1 pl-9"><select class="claim-drop w-full bg-black border border-gray-600 rounded-lg px-2 py-1.5 text-sm" data-idx="' + i + '">' + opts.join('') + '</select></div>' +
    '</div>';
  }).join('');

  el.querySelectorAll('.remove-claim').forEach(btn => btn.addEventListener('click', (e) => {
    e.preventDefault();
    const i = parseInt(btn.dataset.idx, 10);
    if (isNaN(i)) return;
    waiverClaims.splice(i, 1);
    waiverClaimsDirty = true;
    renderClaimList(); renderWaiverAvailableMarks(); saveWaiverClaims();
  }));
  el.querySelectorAll('.move-claim').forEach(btn => btn.addEventListener('click', (e) => {
    e.preventDefault();
    const i = parseInt(btn.dataset.idx, 10);
    const dir = parseInt(btn.dataset.dir, 10);
    const j = i + dir;
    if (isNaN(i) || j < 0 || j >= waiverClaims.length) return;
    const [it] = waiverClaims.splice(i, 1);
    waiverClaims.splice(j, 0, it);
    waiverClaimsDirty = true;
    renderClaimList(); saveWaiverClaims();
  }));
  el.querySelectorAll('.claim-drop').forEach(sel => sel.addEventListener('change', () => {
    const i = parseInt(sel.dataset.idx, 10);
    if (isNaN(i) || !waiverClaims[i]) return;
    waiverClaims[i].drop = sel.value || '';
    waiverClaimsDirty = true;
    saveWaiverClaims();
  }));
}

function setClaimStatus(text, ok) {
  const st = document.getElementById('claim-status');
  if (!st) return;
  st.textContent = text;
  st.className = 'text-sm text-center mt-3 ' + (ok === true ? 'text-emerald-400' : ok === false ? 'text-red-400' : 'text-gray-400');
}

// Saves the whole list (pairs) through the server, one save at a time so fast taps can't land out of order.
function saveWaiverClaims() {
  if (!currentUser || isReadOnlyViewer()) return Promise.resolve(false);
  const snapshot = waiverClaims.map(c => ({ add: c.add, drop: c.drop ? c.drop : null }));
  waiverSaveChain = waiverSaveChain.then(async () => {
    setClaimStatus('Saving…', null);
    try {
      const { data: res, error } = await window.supabaseClient.rpc('save_waiver_claims', { p_token: getSessionToken(), p_pairs: snapshot });
      if (error) throw error;
      if (!res || !res.ok) throw new Error((res && res.message) || 'Could not save claims');
      const saved = snapshot.map(c => ({ add: c.add, drop: c.drop || '' }));
      if (saved.length) data.claims[currentUser] = { ranked: saved.map(c => c.add), drop: null, drops: [], pairs: saved, submittedAt: new Date().toISOString() };
      else delete data.claims[currentUser];
      // Only mark clean if nothing changed while this save was in flight.
      if (JSON.stringify(waiverClaims.map(c => ({ add: c.add, drop: c.drop ? c.drop : null }))) === JSON.stringify(snapshot)) waiverClaimsDirty = false;
      setClaimStatus(saved.length ? 'Saved: ' + saved.length + ' claim' + (saved.length === 1 ? '' : 's') + ' for the next 3:00 AM ET run.' : 'All claims cleared.', true);
      return true;
    } catch (e) {
      setClaimStatus('SAVE FAILED: ' + (e.message || e), false);
      return false;
    }
  });
  return waiverSaveChain;
}

async function clearAllWaiverClaims() {
  if (!currentUser || isReadOnlyViewer()) return;
  if (!waiverClaims.length && !data.claims[currentUser]) { setClaimStatus('You have no saved claims.', null); return; }
  if (!confirm('Clear all of your waiver claims?')) return;
  waiverClaims = [];
  waiverClaimsDirty = true;
  renderClaimList(); renderWaiverAvailableMarks();
  await saveWaiverClaims();
}

// ---------- Next automatic run: always shown in Eastern time ----------
// Schedule comes from the server (waiver_next_run): on/off + skipped days set by the commissioner.
const WAIVER_DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WAIVER_DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let waiverSchedule = null; // { enabled, skip_days, next_run_at, paused_reason }

function waiverSkipDays() {
  const d = waiverSchedule && Array.isArray(waiverSchedule.skip_days) ? waiverSchedule.skip_days : [3, 6];
  return d.map(Number).filter(n => n >= 0 && n <= 6).sort((a, b) => a - b);
}
function waiverJoinDays(days, long) {
  const names = days.map(d => (long ? WAIVER_DAY_LONG : WAIVER_DAY_SHORT)[d]);
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
}
function waiverEtParts(d) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit' })
    .formatToParts(d).reduce((o, p) => (o[p.type] = p.value, o), {});
}
// Local fallback if the server schedule can't be loaded: next 3:00 AM ET not on a skipped day.
function waiverLocalNextRun(now = new Date()) {
  const skip = waiverSkipDays();
  if (skip.length >= 7) return null;
  for (let i = 0; i <= 14; i++) {
    const probe = new Date(now.getTime() + i * 86400000);
    const p = waiverEtParts(probe);
    const dow = WAIVER_DAY_SHORT.indexOf(p.weekday);
    const h = parseInt(p.hour, 10) % 24;
    if (i === 0 && h >= 3) continue;
    if (skip.includes((dow + 6) % 7)) continue; // run at 3 AM ET belongs to the previous night's show day
    return { weekday: p.weekday, month: p.month, day: parseInt(p.day, 10), offsetDays: i, beforeThree: h < 3 };
  }
  return null;
}
function waiverNextRunText() {
  const s = waiverSchedule;
  if (s && s.enabled === false) return 'Automatic waivers are currently paused by the commissioner.';
  const skip = waiverSkipDays();
  if (s && (s.paused_reason === 'all_days_skipped' || skip.length >= 7)) return 'Automatic waivers are on, but every day is currently set to skip.';
  let label = null, rel = '';
  if (s && s.next_run_at) {
    const next = new Date(s.next_run_at);
    const p = waiverEtParts(next);
    const nowP = waiverEtParts(new Date());
    const sameDay = p.year === nowP.year && p.month === nowP.month && p.day === nowP.day;
    const mins = Math.max(0, Math.round((next.getTime() - Date.now()) / 60000));
    label = p.weekday + ', ' + p.month + ' ' + parseInt(p.day, 10);
    rel = sameDay ? ' (today, in ' : mins < 24 * 60 ? ' (tomorrow, in ' : ' (in ';
    rel += Math.floor(mins / 60) + 'h ' + String(mins % 60).padStart(2, '0') + 'm)';
  } else {
    const l = waiverLocalNextRun();
    if (!l) return 'Automatic waivers are on, but every day is currently set to skip.';
    label = l.weekday + ', ' + l.month + ' ' + l.day;
  }
  return 'Next waivers run: ' + label + ' at 3:00 AM ET' + rel + (skip.length ? ' (skipping ' + waiverJoinDays(skip, false) + (skip.length > 1 ? ' nights' : ' night') + ')' : '');
}
async function loadWaiverSchedule() {
  try {
    const { data: res, error } = await window.supabaseClient.rpc('waiver_next_run', {});
    if (!error && res && typeof res === 'object' && 'enabled' in res) waiverSchedule = res;
  } catch (e) {}
  updateWaiverNextRun();
  renderWaiverScheduleControls();
}
function updateWaiverNextRun() {
  const txt = waiverNextRunText();
  const a = document.getElementById('waiver-next-run-text');
  if (a) a.textContent = txt;
  const b = document.getElementById('waiver-deadline-status');
  if (b) b.textContent = txt;
}
setInterval(() => { try { if (currentUser) loadWaiverSchedule(); else updateWaiverNextRun(); } catch (e) {} }, 60000);

// ---------- Commissioner: Automatic Waivers Schedule ----------
let waiverSchedDraft = null; // { enabled, skip: number[] }
function waiverSchedCurrent() {
  return { enabled: !(waiverSchedule && waiverSchedule.enabled === false), skip: waiverSkipDays() };
}
function renderWaiverScheduleControls() {
  const days = document.getElementById('waiver-sched-days');
  const toggle = document.getElementById('waiver-sched-toggle');
  if (!days || !toggle) return;
  if (!waiverSchedDraft) waiverSchedDraft = waiverSchedCurrent();
  const d = waiverSchedDraft;
  toggle.textContent = d.enabled ? 'ON' : 'PAUSED';
  toggle.setAttribute('aria-checked', d.enabled ? 'true' : 'false');
  toggle.className = 'px-4 py-1.5 rounded-full text-sm font-bold ' + (d.enabled ? 'bg-green-700 text-white' : 'bg-gray-600 text-gray-200');
  days.innerHTML = WAIVER_DAY_SHORT.map((n, i) => {
    const runs = !d.skip.includes(i);
    return '<button type="button" data-waiver-day="' + i + '" aria-pressed="' + runs + '" title="' + (runs ? 'Runs' : 'Skipped') + '" class="px-3 py-2 rounded-lg text-sm font-bold border ' +
      (runs ? 'bg-aew-gold text-black border-aew-gold' : 'bg-black text-gray-500 border-gray-700 line-through') + '">' + n +
      '<span class="block text-[10px] font-normal no-underline" style="text-decoration:none">' + (runs ? 'Runs' : 'Skipped') + '</span></button>';
  }).join('');
  const ro = !isCommissioner();
  toggle.disabled = ro;
  const save = document.getElementById('waiver-sched-save');
  if (save) save.disabled = ro;
  days.querySelectorAll('button').forEach(b => { b.disabled = ro; });
}
function setWaiverSchedStatus(msg, ok) {
  const el = document.getElementById('waiver-sched-status');
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'mt-2 text-sm ' + (ok === false ? 'text-red-400' : ok === true ? 'text-green-400' : 'text-gray-400');
}
async function saveWaiverSchedule() {
  if (!isCommissioner()) { setWaiverSchedStatus('Only the commissioner can change the waiver schedule.', false); return; }
  if (!waiverSchedDraft) waiverSchedDraft = waiverSchedCurrent();
  const d = waiverSchedDraft;
  setWaiverSchedStatus('Saving...', null);
  try {
    const { data: res, error } = await window.supabaseClient.rpc('set_waiver_schedule', { p_token: getSessionToken(), p_enabled: d.enabled, p_skip_days: d.skip });
    if (error) throw error;
    if (!res || !res.ok) throw new Error((res && res.message) || 'Could not save the waiver schedule.');
    waiverSchedule = { enabled: res.enabled, skip_days: res.skip_days, next_run_at: res.next_run_at, paused_reason: res.paused_reason };
    waiverSchedDraft = waiverSchedCurrent();
    updateWaiverNextRun();
    renderWaiverScheduleControls();
    const skip = waiverSkipDays();
    setWaiverSchedStatus('Saved. Automatic waivers are ' + (waiverSchedule.enabled ? 'ON' : 'PAUSED') + (skip.length ? '; skipped days: ' + waiverJoinDays(skip, true) : '; runs every day') + '.', true);
  } catch (e) {
    setWaiverSchedStatus('Save failed: ' + (e.message || e), false);
  }
}
document.addEventListener('click', (ev) => {
  const t = ev.target.closest && ev.target.closest('#waiver-sched-toggle, #waiver-sched-days button, #waiver-sched-save');
  if (!t || !isCommissioner()) return;
  if (!waiverSchedDraft) waiverSchedDraft = waiverSchedCurrent();
  if (t.id === 'waiver-sched-toggle') {
    waiverSchedDraft.enabled = !waiverSchedDraft.enabled;
    renderWaiverScheduleControls(); setWaiverSchedStatus('Not saved yet. Click Save Waiver Schedule.', null);
  } else if (t.id === 'waiver-sched-save') {
    saveWaiverSchedule();
  } else if (t.dataset && t.dataset.waiverDay !== undefined) {
    const i = parseInt(t.dataset.waiverDay, 10);
    waiverSchedDraft.skip = waiverSchedDraft.skip.includes(i) ? waiverSchedDraft.skip.filter(x => x !== i) : waiverSchedDraft.skip.concat([i]).sort((a, b) => a - b);
    renderWaiverScheduleControls(); setWaiverSchedStatus('Not saved yet. Click Save Waiver Schedule.', null);
  }
});


async function renderWaiverReportsInto(el) {
  if (!el) return;
  const { data: rows } = await window.supabaseClient.from('waiver_reports').select('*').order('created_at', { ascending: false }).limit(10);
  if (!rows || !rows.length) { el.innerHTML = '<p class="text-gray-500 text-sm">No waiver runs yet</p>'; return; }
  el.innerHTML = rows.map(r => {
    const raw = String(r.report || '');
    const isNew = /^\s*WAIVER RUN/.test(raw);
    const text = isNew ? raw : normalizeWaiverReportText(raw);
    const cut = text.search(/\n\n(DETAILS|NOT AWARDED)\n/);
    const top = cut >= 0 ? text.slice(0, cut) : text;
    const details = cut >= 0 ? text.slice(cut + 2) : '';
    const when = new Date(r.created_at).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' ET';
    return '<div class="bg-black/40 rounded-lg px-3 py-2 border border-gray-800 mb-2">' +
      '<div class="text-xs text-gray-500 mb-1">' + waiverEsc(when) + '</div>' +
      '<pre class="text-sm text-gray-200 whitespace-pre-wrap font-sans select-text">' + waiverEsc(top) + '</pre>' +
      (details ? '<details class="mt-1"><summary class="text-xs text-gray-400 cursor-pointer">Not awarded / details</summary><pre class="text-xs text-gray-400 whitespace-pre-wrap font-sans select-text">' + waiverEsc(details) + '</pre></details>' : '') +
    '</div>';
  }).join('');
}
function renderWaiverReportsPublic() { return renderWaiverReportsInto(document.getElementById('waiver-reports-public')).catch(() => {}); }


function renderScoringTable() {
  const tbody = document.getElementById('scoring-table');
  if (!tbody) return;
  let html = '';
  let lastSection = '';
  SCORING.forEach(row => {
    if (row.section !== lastSection) {
      const labels = {
        'non-title': 'NON-TITLE',
        'non-aew': 'NON-AEW TITLES',
        'mid': 'MIDCARD TITLES (TNT / TBS / Int\'l / Tags / Continental)',
        'world': 'WORLD TITLES'
      };
      html += `<tr><td colspan="3" class="pt-4 pb-1 text-xs font-bold text-gray-500 uppercase tracking-wider">${labels[row.section] || ''}</td></tr>`;
      lastSection = row.section;
    }
    html += `
      <tr class="border-b border-gray-800/50">
        <td class="py-2 pr-4">${row.action}</td>
        <td class="text-center py-2 font-mono">${row.tv}</td>
        <td class="text-center py-2 font-mono">${row.ppv}</td>
      </tr>`;
  });
  tbody.innerHTML = html;
}

function renderCommissioner() {
  if (typeof loadWaiverSchedule === 'function') { loadWaiverSchedule(); }
  try { fillDivisionSetupForm(); } catch (e) {}
  try { renderSeasonLineup(); } catch (e) { console.warn(e); }
  try { fillNewSeasonForm(); } catch (e) { console.warn(e); }
  try { fillResetPinSelect(); } catch (e) {}
  try { fillNewSeasonChampionAndName(); } catch (e) { console.warn(e); }
  try { wirePastChampionsEditor(); fillSeasonNameEditor(); renderPastChampionsEditor(); } catch (e) { console.warn(e); }
  try {
    const wr = document.getElementById('wheel-region');
    if (wr) { const cur = wr.value; wr.innerHTML = getLeagueDivisions().map(d => `<option value="${d}">${divisionLabel(d)}</option>`).join(''); if (cur) wr.value = cur; }
  } catch (e) {}
  try { renderCommishTradeQueue(); } catch (e) {}
  try { renderCalendarAdmin(); } catch (e) { console.warn(e); }
  try { fillWrestlerNameList(); } catch (e) {}
  // Populate selects etc.
  const players = Object.entries(data.users)
    .filter(([_, u]) => u.division)
    .map(([pin, u]) => ({ pin, name: u.name, division: u.division }));

  ['fo-award-player', 'fo-activate-player'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = '<option value="">Select player...</option>' +
      players.map(p => `<option value="${p.pin}">${p.name} (${p.division})</option>`).join('');
  });

  const heldEl = document.getElementById('fo-held-list');
  if (heldEl) {
    const entries = [];
    Object.entries(data.foreignObjects || {}).forEach(([pin, list]) => {
      const u = data.users[pin];
      if (!u) return;
      list.forEach(fo => {
        entries.push(`<div class="flex justify-between items-center gap-2">
          <span>${u.name}</span>
          <span class="text-aew-gold">${fo.name}${fo.banked ? ' (banked)' : ''}</span>
          <button type="button" class="fo-clear-held text-[10px] bg-red-800 hover:bg-red-700 text-white font-bold px-2 py-0.5 rounded" data-pin="${pin}" data-fo="${fo.id}">Clear</button>
        </div>`);
      });
    });
    heldEl.innerHTML = entries.length ? entries.join('') : '<p class="text-gray-500">None awarded yet</p>';
  }
  if (typeof fillActivateFOTypes === 'function') fillActivateFOTypes();

  // Roster count
  const countEl = document.getElementById('roster-count');
  if (countEl) countEl.textContent = `${data.masterRoster.length} wrestlers currently in the pool`;

  const upload = document.getElementById('roster-upload');
  if (upload) upload.value = data.masterRoster.join('\n');

  updateDeadlineStatus();
  drawWheel();
  renderChampionsEditor();
  renderForeignObjects();
  renderScoreInputs();
  populateEditRosterSelect();
  renderFantasyChampSelect();
  renderWaiverReports();
  const scoreEvent = document.getElementById('score-event');
  if (scoreEvent && scoreEvent.options.length <= 1) {
    const events = ['Dynamite', 'Collision', 'Rampage', 'PPV / Special', 'Foreign Object', 'Other'];
    events.forEach(e => {
      const opt = document.createElement('option');
      opt.value = e;
      opt.textContent = e;
      scoreEvent.appendChild(opt);
    });
  }
}

// ---------- Wheel ----------
function drawWheelOn(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const center = canvas.width / 2;
  const radius = center - 8;
  const segAngle = (2 * Math.PI) / WHEEL_SEGMENTS.length;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  WHEEL_SEGMENTS.forEach((seg, i) => {
    const start = i * segAngle - Math.PI / 2;
    const end = start + segAngle;
    ctx.beginPath();
    ctx.moveTo(center, center);
    ctx.arc(center, center, radius, start, end);
    ctx.closePath();
    ctx.fillStyle = seg.color;
    ctx.fill();
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.save();
    ctx.translate(center, center);
    ctx.rotate(start + segAngle / 2);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText((seg.label || '').split('\n')[0], radius * 0.55, 4);
    ctx.restore();
  });
}

function drawWheel() {
  const canvas = document.getElementById('wheel-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const center = 128;
  const radius = 120;
  const segAngle = (2 * Math.PI) / WHEEL_SEGMENTS.length;
  ctx.clearRect(0, 0, 256, 256);
  WHEEL_SEGMENTS.forEach((seg, i) => {
    const start = i * segAngle - Math.PI / 2;
    const end = start + segAngle;
    ctx.beginPath();
    ctx.moveTo(center, center);
    ctx.arc(center, center, radius, start, end);
    ctx.closePath();
    ctx.fillStyle = seg.color;
    ctx.fill();
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.save();
    ctx.translate(center, center);
    ctx.rotate(start + segAngle / 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px sans-serif';
    const lines = seg.label.split('\n');
    lines.forEach((line, li) => {
      ctx.fillText(line, radius * 0.62, (li - (lines.length - 1) / 2) * 13);
    });
    ctx.restore();
  });
  ctx.beginPath();
  ctx.arc(center, center, 18, 0, 2 * Math.PI);
  ctx.fillStyle = '#111';
  ctx.fill();
  ctx.strokeStyle = '#f5c518';
  ctx.lineWidth = 3;
  ctx.stroke();
}

let lastPlayedWheelId = null;

function publishWheelSpin(payload) {
  return window.supabaseClient.from('settings').upsert({
    key: 'wheel_live_spin',
    value: JSON.stringify(payload)
  });
}

async function broadcastWheelResult(region, label) {
  const msg = 'WHEEL OF BOOM — ' + String(region || '').replace(/_/g, ' ').toUpperCase() + '\nResult: ' + String(label || '').replace(/\n/g, ' ');
  try {
    const { error } = await window.supabaseClient.rpc('commish_send_broadcast', {
      p_token: getSessionToken() || '',
      p_target: 'all',
      p_message: msg
    });
    if (error) console.warn('wheel broadcast', error);
  } catch (e) {
    console.warn('wheel broadcast', e);
  }
}

function playWheelOnCanvas(canvas, targetRotation, durationMs, onDone) {
  if (!canvas) { if (onDone) onDone(); return; }
  drawWheelOn(canvas);
  canvas.style.transition = 'none';
  canvas.style.transform = 'rotate(0deg)';
  void canvas.offsetWidth;
  canvas.style.transition = 'transform ' + durationMs + 'ms cubic-bezier(0.12, 0.7, 0.1, 1)';
  canvas.style.transform = 'rotate(' + targetRotation + 'deg)';
  setTimeout(() => { if (onDone) onDone(); }, durationMs + 50);
}

function showWheelLiveModal(ev, isReplay) {
  const modal = document.getElementById('wheel-live-modal');
  const sub = document.getElementById('wheel-live-sub');
  const res = document.getElementById('wheel-live-result');
  const canvas = document.getElementById('wheel-live-canvas');
  if (!modal || !canvas) return;
  modal.classList.remove('hidden');
  if (sub) sub.textContent = (isReplay ? 'Replay — ' : 'LIVE — ') + String(ev.region || '').replace(/_/g, ' ').toUpperCase();
  if (res) res.textContent = ev.spinning ? 'Spinning...' : (ev.label || '');
  const elapsed = ev.startedAt ? Date.now() - new Date(ev.startedAt).getTime() : 99999;
  const dur = ev.durationMs || 4200;
  if (ev.spinning && elapsed < dur) {
    const remain = Math.max(400, dur - elapsed);
    playWheelOnCanvas(canvas, ev.targetRotation, remain, () => {
      if (res) res.textContent = ev.label || '';
    });
  } else {
    drawWheelOn(canvas);
    canvas.style.transition = 'none';
    canvas.style.transform = 'rotate(' + (ev.targetRotation || 0) + 'deg)';
    if (res) res.textContent = ev.label || '';
  }
}

async function pollWheelLive() {
  if (!window.supabaseClient || !currentUser) return;
  try {
    const { data: row } = await window.supabaseClient.from('settings').select('value').eq('key', 'wheel_live_spin').maybeSingle();
    if (!row?.value) return;
    const ev = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    if (!ev || !ev.id) return;
    if (ev.id === lastPlayedWheelId) return;
    lastPlayedWheelId = ev.id;
    showWheelLiveModal(ev, false);
  } catch (e) {}
}

function replayLastWheel() {
  pollWheelLiveReplay();
}

async function pollWheelLiveReplay() {
  try {
    const { data: row } = await window.supabaseClient.from('settings').select('value').eq('key', 'wheel_live_spin').maybeSingle();
    if (!row?.value) return alert('No spin to replay yet.');
    const ev = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    lastPlayedWheelId = null;
    ev.spinning = true;
    ev.startedAt = new Date().toISOString();
    showWheelLiveModal(ev, true);
    lastPlayedWheelId = ev.id;
  } catch (e) {
    alert('Could not load last spin');
  }
}

function spinWheel() {
  if (typeof guardReadOnly === 'function' && guardReadOnly('spin the Wheel of Boom')) return;
  if (isSpinning) return;
  isSpinning = true;
  document.getElementById('wheel-result').textContent = 'Spinning...';
  const segAngle = 360 / WHEEL_SEGMENTS.length;
  const randomIndex = Math.floor(Math.random() * WHEEL_SEGMENTS.length);
  const extraSpins = 5 + Math.random() * 3;
  const targetRotation = extraSpins * 360 + (360 - randomIndex * segAngle - segAngle / 2);
  wheelRotation = targetRotation;
  const canvas = document.getElementById('wheel-canvas');
  const result = WHEEL_SEGMENTS[randomIndex];
  const region = document.getElementById('wheel-region')?.value || getLeagueDivisions()[0] || 'east';
  const label = String(result.label || '').replace(/\n/g, ' ');
  const ev = {
    id: 'w' + Date.now(),
    spinning: true,
    region,
    label,
    randomIndex,
    targetRotation,
    startedAt: new Date().toISOString(),
    durationMs: 4200,
    by: currentUser
  };
  lastPlayedWheelId = ev.id;
  publishWheelSpin(ev);
  playWheelOnCanvas(canvas, targetRotation, 4200, () => {
    document.getElementById('wheel-result').innerHTML =
      '<span class="text-aew-gold">' + label + '</span><br><span class="text-sm text-gray-400">' + region.replace(/_/g, ' ').toUpperCase() + ' — sent live to the league</span>';
    isSpinning = false;
    ev.spinning = false;
    publishWheelSpin(ev);
    broadcastWheelResult(region, label);
    const victim = lastPlacePin(region);
    if (victim) {
      const who = (data.users[victim] && data.users[victim].name) || victim;
      applyWheelSegment(victim, result).then((msg) => {
        const el = document.getElementById('wheel-result');
        if (el) el.innerHTML += '<br><span class="text-sm text-emerald-400">Applied to last place (' + who + '): ' + msg + '</span>';
        foLog(msg);
        try { renderStandings(); } catch (e) {}
        try { populateEditRosterSelect(); } catch (e) {}
      }).catch((e) => alert('Wheel apply failed: ' + (e.message || e)));
    } else {
      alert('No last-place team in ' + region + '. Result was not applied.');
    }
  });
}

// ---------- Coin Flip ----------
function flipCoin() {
  const a = document.getElementById('coin-team-a')?.value.trim() || 'Team A';
  const b = document.getElementById('coin-team-b')?.value.trim() || 'Team B';
  const winner = Math.random() < 0.5 ? a : b;
  document.getElementById('coin-result').innerHTML =
    `<span class="text-aew-gold">${winner}</span> wins the flip`;
}

// ---------- Waiver processing ----------
function rosterHas(roster, name) {
  const k = (name || '').toLowerCase().trim();
  return (roster || []).some(w => (w || '').toLowerCase().trim() === k);
}
function rosterWithout(roster, name) {
  const k = (name || '').toLowerCase().trim();
  return (roster || []).filter(w => (w || '').toLowerCase().trim() !== k);
}
function availableHas(list, name) {
  const k = (name || '').toLowerCase().trim();
  return (list || []).some(w => (w || '').toLowerCase().trim() === k);
}
function availableCanonical(list, name) {
  const k = (name || '').toLowerCase().trim();
  return (list || []).find(w => (w || '').toLowerCase().trim() === k) || name;
}

async function reloadClaimsFromDb() {
  const sb = window.supabaseClient;
  if (!sb) return;
  const { data: claims } = await sb.from('claims').select('pin, ranked, drop, drops, submitted_at');
  data.claims = {};
  (claims || []).forEach(c => {
    data.claims[c.pin] = {
      ranked: c.ranked || [],
      drop: c.drop || null,
      drops: c.drops || (c.drop ? [c.drop] : []),
      submittedAt: c.submitted_at
    };
  });
  // Merge drops from settings (for DBs that lack claims.drop column)
  try {
    const { data: dropRows } = await sb.from('settings').select('key, value').like('key', 'claim_drops_%');
    (dropRows || []).forEach(row => {
      const pin = String(row.key || '').replace(/^claim_drops_/, '');
      if (!pin || !data.claims[pin]) return;
      let parsed = row.value;
      try { parsed = typeof parsed === 'string' ? JSON.parse(parsed) : parsed; } catch (_) {}
      if (parsed && typeof parsed === 'object') {
        if (parsed.drop) data.claims[pin].drop = parsed.drop;
        if (Array.isArray(parsed.drops)) data.claims[pin].drops = parsed.drops;
      }
    });
  } catch (e) { console.warn('claim drops load', e); }
}


async function tryAutoProcessWaivers() {
  if (!window.supabaseClient) return;
  if (!data.waiverDeadline) return;
  if (!waiverDeadlinePassed()) return;
  // Only commissioner session should write (avoids races from every open tab)
  if (!isCommissioner()) return;
  try {
    const { data: row } = await window.supabaseClient
      .from('settings')
      .select('value')
      .eq('key', 'last_processed_deadline')
      .maybeSingle();
    if (row?.value && row.value === data.waiverDeadline) return; // already done
    console.log('Auto-processing waivers for deadline', data.waiverDeadline);
    await processWaivers({ silent: true });
  } catch (e) {
    console.warn('tryAutoProcessWaivers', e);
  }
}

// ----- Waiver order + system coin flip for ties (same as rapid-processor) -----
// Fewest team points first. Teams tied on points get a random order drawn at run time with
// crypto.getRandomValues (fair coin flip for two, random draw for 3+). Never by team id.
function waiverSecureRandomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) { crypto.getRandomValues(buf); if (buf[0] < limit) return buf[0] % n; }
}
function waiverSecureShuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = waiverSecureRandomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function buildWaiverOrder(teams) {
  const byPts = new Map();
  teams.forEach((t) => { if (!byPts.has(t.points)) byPts.set(t.points, []); byPts.get(t.points).push(t); });
  const order = []; const ties = [];
  [...byPts.keys()].sort((a, b) => a - b).forEach((p) => {
    const g = byPts.get(p);
    if (g.length > 1) { const drawn = waiverSecureShuffle(g); ties.push({ points: p, names: drawn.map((t) => t.name) }); order.push(...drawn); }
    else order.push(g[0]);
  });
  return { order, ties };
}
function waiverOrderLine(label, order, ties) {
  let line = `\u{1F522} ${String(label).toUpperCase()} order: ` + (order.length ? order.map((t) => `${t.name} ${t.points}`).join(', ') : 'no teams');
  if (ties.length) {
    const many = ties.length > 1;
    const parts = ties.map((t) => t.names.length === 2
      ? `${t.names[0]} won` + (many ? ` at ${t.points}` : '')
      : `${t.names.join(', ')} drawn in that order` + (many ? ` at ${t.points}` : ''));
    line += ` (${many ? 'ties' : 'tie'} broken by coin flip: ${parts.join('; ')})`;
  }
  return line;
}

async function processWaivers() {
  if (!isCommissioner()) { alert('Only the commissioner can run waivers.'); return; }
  if (!confirm('Run waivers now?\n\nThis processes every pending claim exactly like the nightly 3:00 AM ET run.')) return;
  const log = document.getElementById('waiver-log');
  if (log) log.innerHTML = '<p class="text-gray-400">Processing...</p>';
  try {
    const { data: res, error } = await window.supabaseClient.rpc('process_waivers', { p_token: getSessionToken() });
    if (error) throw error;
    if (!res || !res.ok) throw new Error((res && res.message) || 'Waiver run failed');
    if (log) log.innerHTML = '<pre class="text-sm text-gray-200 whitespace-pre-wrap font-sans">' + waiverEsc(res.report || '') + '</pre>';
  } catch (e) {
    if (log) log.innerHTML = '<p class="text-red-400">Waiver run failed: ' + waiverEsc(e.message || e) + '</p>';
    return;
  }
  await loadAllData();
  renderStandings();
  renderWaiver();
  renderWaiverReports();
}

// ----- Waiver report layout + copy (same layout as formatWaiverReport() in rapid-processor) -----
const WAIVER_ALERT_HEADER = 'WAIVER WIRE AUTO-RUN COMPLETE';
function formatWaiverReport(lines, ctx) {
  const all = (lines || []).map((l) => String(l).replace(/<[^>]+>/g, '').trim()).filter(Boolean);
  if (!all.length) return 'No successful claims this run.';
  // Waiver order lines ("\u{1F522} WEST order: ...") go at the top of their division's section.
  const isOrder = (l) => l.startsWith('\u{1F522}');
  const orderLines = all.filter(isOrder);
  const clean = all.filter((l) => !isOrder(l));
  const orderLabel = (l) => { const m = l.match(/^\S+\s+(.+?) order:/); return m ? m[1].toUpperCase() : ''; };
  const isMove = (l) => l.startsWith('\u2705');
  const dedupe = (arr) => {
    const counts = new Map();
    arr.forEach((l) => counts.set(l, (counts.get(l) || 0) + 1));
    return [...counts.entries()].map(([l, n]) => (n > 1 ? `${l} (x${n})` : l));
  };
  const moves = clean.filter(isMove);
  const others = clean.filter((l) => !isMove(l));
  const teams = (ctx && Array.isArray(ctx.teams)) ? ctx.teams : null;
  if (!teams || !teams.length) {
    const details = dedupe(others);
    return `MOVES MADE (${moves.length})\n` + orderLines.map((l) => l + '\n').join('') + (moves.length ? moves.join('\n') : 'None') +
      (details.length ? '\n\nDETAILS\n' + details.join('\n') : '');
  }
  // Group by each team's current division; teams in standings order (most points first).
  const divs = ((ctx && ctx.divisions) || []).map((d) => ({ slug: String(d.slug || '').toLowerCase(), label: String(d.label || d.slug || '').toUpperCase() }));
  const teamInfo = new Map();
  teams.forEach((t) => teamInfo.set(String(t.name || '').toUpperCase(), { div: String(t.division || '').toLowerCase(), points: Number(t.points) || 0 }));
  const groupsOrder = divs.map((d) => d.slug);
  teams.forEach((t) => { const s = String(t.division || '').toLowerCase(); if (s && !groupsOrder.includes(s)) groupsOrder.push(s); });
  const labelOf = (slug) => (divs.find((d) => d.slug === slug) || { label: slug.toUpperCase() }).label || 'OTHER';
  const teamOf = (l) => { const m = l.match(/^\S+\s+(\S+)/); return m ? m[1].toUpperCase() : ''; };
  const group = (arr) => {
    const by = new Map();
    arr.forEach((l, i) => {
      const t = teamOf(l); const info = teamInfo.get(t);
      const g = info && info.div ? info.div : '__other';
      if (!by.has(g)) by.set(g, []);
      by.get(g).push({ l, i, t, pts: info ? info.points : -Infinity });
    });
    const keys = groupsOrder.filter((g) => by.has(g)).concat(by.has('__other') ? ['__other'] : []);
    return keys.map((g) => {
      const items = by.get(g);
      const firstIdx = new Map();
      items.forEach((x) => { if (!firstIdx.has(x.t)) firstIdx.set(x.t, x.i); });
      items.sort((a, b) => (b.pts - a.pts) || (firstIdx.get(a.t) - firstIdx.get(b.t)) || (a.i - b.i));
      return { label: g === '__other' ? 'OTHER' : labelOf(g), lines: items.map((x) => x.l) };
    });
  };
  let out = `MOVES MADE (${moves.length})`;
  const mg = group(moves);
  const divLabels = groupsOrder.map((g) => labelOf(g)).filter((lab, i, a) => a.indexOf(lab) === i);
  const sections = divLabels
    .map((lab) => ({ label: lab, lines: (mg.find((g) => g.label === lab) || { lines: [] }).lines }))
    .concat(mg.filter((g) => !divLabels.includes(g.label)));
  // Order lines for no known division (shared roster "LEAGUE order") sit right under MOVES MADE.
  orderLines.filter((l) => !sections.some((g) => g.label === orderLabel(l))).forEach((l) => { out += '\n' + l; });
  if (!moves.length && !orderLines.length) out += '\nNone';
  sections.filter((g) => g.lines.length || orderLines.some((l) => orderLabel(l) === g.label)).forEach((g) => {
    out += `\n${g.label} (${g.lines.length})`;
    orderLines.filter((l) => orderLabel(l) === g.label).forEach((l) => { out += '\n' + l; });
    out += g.lines.length ? '\n' + g.lines.join('\n') : '\nNone';
  });
  const dg = group(others);
  if (dg.length) {
    out += '\n\nDETAILS';
    dg.forEach((g) => { out += `\n${g.label}\n` + dedupe(g.lines).join('\n'); });
  }
  return out;
}

/** Any stored report (old flat list, new layout, or app-run with <strong>) -> new plain-text layout. */
function normalizeWaiverReportText(text) {
  let t = String(text || '').replace(/<[^>]+>/g, '');
  t = t.replace(new RegExp('^\\s*' + WAIVER_ALERT_HEADER + '\\s*'), '');
  if (/^\s*No successful claims this run\.?\s*$/.test(t)) return 'No successful claims this run.';
  let lines = t.split('\n');
  if (/^\s*MOVES MADE \(\d+\)/.test(t)) {
    // Already new layout: expand "(xN)" and drop headings, then regroup with current divisions.
    lines = lines.filter(l => /^\S*[\u2705\u21aa\u26a0\u274c\ud83d\udeab\udd22]/.test(l.trim())).flatMap(l => {
      const m = l.trim().match(/^(.*) \(x(\d+)\)$/);
      return m ? Array(Number(m[2])).fill(m[1]) : [l.trim()];
    });
  }
  return formatWaiverReport(lines, waiverReportContext());
}
function waiverReportContext() {
  const slugs = (typeof getLeagueDivisions === 'function' ? getLeagueDivisions() : []) || [];
  const names = (data.divisionSetup && Array.isArray(data.divisionSetup.names)) ? data.divisionSetup.names : [];
  return {
    divisions: slugs.map(slug => {
      const hit = names.find(n => String(n.slug).toLowerCase() === String(slug).toLowerCase());
      return { slug, label: hit && hit.name ? hit.name : slug };
    }),
    teams: Object.entries(data.users || {}).filter(([, u]) => u && u.name && !u.readOnly)
      .map(([pin, u]) => ({ name: u.name, division: u.division, points: (data.points || {})[pin] || 0 }))
  };
}
function isWaiverAlert(message) { return String(message || '').trim().startsWith(WAIVER_ALERT_HEADER); }
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    if (ok) return true;
  } catch (e) { /* fall through */ }
  return false;
}
/** Copy with a "Copied!" label; if the browser blocks copying, show the text selected so it can be copied by hand. */
async function copyWithFeedback(btn, text) {
  const ok = await copyTextToClipboard(text);
  if (btn) {
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = ok ? 'Copied!' : 'Select & copy below';
    setTimeout(() => { btn.textContent = old; }, 2000);
  }
  if (!ok) {
    let box = document.getElementById('copy-fallback-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'copy-fallback-box';
      box.className = 'fixed inset-x-0 bottom-0 z-[200] bg-gray-900 border-t border-aew-gold p-3';
      box.innerHTML = '<div class="text-xs text-gray-300 mb-1">Copying is blocked here. Text is selected \u2014 long-press or Ctrl+C to copy.</div><textarea class="w-full h-40 bg-black text-white text-sm p-2 rounded"></textarea><button type="button" class="mt-2 bg-gray-700 px-3 py-1 rounded text-sm">Close</button>';
      document.body.appendChild(box);
      box.querySelector('button').addEventListener('click', () => box.remove());
    }
    const ta = box.querySelector('textarea');
    ta.value = text; ta.focus(); ta.select();
  }
  return ok;
}

async function renderWaiverReports() {
  const el = document.getElementById('waiver-reports-list');
  if (!el) return;
  const { data: rows } = await window.supabaseClient
    .from('waiver_reports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(10);
  if (!rows || !rows.length) {
    el.innerHTML = '<p class="text-gray-500 text-sm">No waiver runs yet</p>';
    return;
  }
  const esc = (x) => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  el.innerHTML = rows.map((r, i) => {
    const text = /^\s*WAIVER RUN/.test(String(r.report || '')) ? String(r.report) : normalizeWaiverReportText(r.report);
    const cut = text.indexOf('\n\nDETAILS\n');
    const top = cut >= 0 ? text.slice(0, cut) : text;
    const details = cut >= 0 ? text.slice(cut + 2) : '';
    return `
    <div class="bg-black/40 rounded-lg px-3 py-2 border border-gray-800 mb-2">
      <div class="flex items-center justify-between gap-2 mb-1">
        <div class="text-xs text-gray-500">${new Date(r.created_at).toLocaleString()}</div>
        <button type="button" class="wr-copy text-xs bg-gray-700 hover:bg-gray-600 px-2 py-0.5 rounded" data-idx="${i}">Copy report</button>
      </div>
      <pre class="text-sm text-gray-200 whitespace-pre-wrap font-sans select-text">${esc(top)}</pre>
      ${details ? `<details class="mt-1"><summary class="text-xs text-gray-400 cursor-pointer">Details</summary><pre class="text-xs text-gray-400 whitespace-pre-wrap font-sans select-text">${esc(details)}</pre></details>` : ''}
    </div>`;
  }).join('');
  el.querySelectorAll('.wr-copy').forEach(btn => btn.addEventListener('click', () => {
    const r = rows[Number(btn.dataset.idx)];
    copyWithFeedback(btn, WAIVER_ALERT_HEADER + ' \u2014 ' + new Date(r.created_at).toLocaleString() + '\n\n' + (/^\s*WAIVER RUN/.test(String(r.report || '')) ? String(r.report) : normalizeWaiverReportText(r.report)));
  }));
}


// ---------- Deadline ----------
function updateDeadlineStatus() {
  if (typeof updateWaiverNextRun === 'function') { updateWaiverNextRun(); return; } // nightly 3:00 AM ET schedule replaced the old deadline
  const el = document.getElementById('waiver-deadline-status');
  if (!el) return;
  if (!data.waiverDeadline) {
    el.innerHTML = '<span class="text-gray-500">No deadline set</span>';
    return;
  }
  const deadline = new Date(data.waiverDeadline);
  const now = new Date();
  const diff = deadline - now;
  if (diff <= 0) {
    el.innerHTML = `<span class="text-aew-gold font-bold">Deadline passed</span><br>
                    <span class="text-xs text-gray-400">Set: ${deadline.toLocaleString()}</span>`;
  } else {
    const hours = Math.floor(diff / 3600000);
    const mins = Math.floor((diff % 3600000) / 60000);
    el.innerHTML = `<span class="text-emerald-400">Deadline: ${deadline.toLocaleString()}</span><br>
                    <span class="text-xs text-gray-400">Time remaining: ${hours}h ${mins}m</span>`;
  }
}

async function setWaiverDeadlineUI() {
  const date = document.getElementById('waiver-date')?.value;
  const time = document.getElementById('waiver-time')?.value;
  if (!date || !time) return alert('Pick both a date and time');
  const deadline = new Date(`${date}T${time}`);
  if (isNaN(deadline.getTime())) return alert('Invalid date/time');
  await setWaiverDeadline(deadline.toISOString());
  updateDeadlineStatus();
  updateWaiverDeadlineBanner();
  alert(`Waiver deadline set to ${deadline.toLocaleString()}`);
}

// ---------- Boot ----------
async function enterApp() {
  const u = data.users[currentUser];
  if (!u) {
    console.error('enterApp: team not found for this login');
    document.getElementById('login-screen')?.classList.remove('hidden');
    document.getElementById('app')?.classList.add('hidden');
    const err = document.getElementById('login-error');
    if (err) {
      err.textContent = 'Your login could not be restored. Log in again.';
      err.classList.remove('hidden');
    }
    return;
  }
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.documentElement.classList.remove('aew-restoring');

  const badge = (u.name || currentUser) + (u.isCommissioner ? ' ⭐' : '') + (isReadOnlyViewer() ? ' (view only)' : '');
  document.getElementById('user-badge').textContent = badge;

  if (canViewCommissionerTools()) {
    document.getElementById('commish-nav')?.classList.remove('hidden');
    document.getElementById('broadcast-nav')?.classList.remove('hidden');
  } else {
    document.getElementById('commish-nav')?.classList.add('hidden');
    document.getElementById('broadcast-nav')?.classList.add('hidden');
  }

  // Disable write controls for observer after paint
  setTimeout(() => applyReadOnlyMode(), 0);
  if (purgeCheckInterval) clearInterval(purgeCheckInterval);
  purgeCheckInterval = setInterval(() => {
    checkAndRunScheduledPurge().catch(() => {});
  }, 60000);
  // Check for pending RED ALERTs
  loadPendingBroadcasts(); pollWheelLive();
  let tab = 'standings';
  try { tab = localStorage.getItem('aew_current_tab') || 'standings'; } catch (e) {}
  // Guard restricted tabs
  if ((tab === 'commissioner' || tab === 'broadcast') && !canViewCommissionerTools()) tab = 'standings';
  if (!document.getElementById('tab-' + tab)) tab = 'standings';
  showTab(tab);
}


function renderLeagueRosters() {
  const el = document.getElementById('league-rosters-view');
  if (!el) return;

  const setup = getDivisionSetup();
  const groups = Number(setup.count) === 1
    ? [{ name: '', color: '', teams: Object.entries(data.users).filter(([_, u]) => u.division && !u.readOnly) }]
    : (setup.names || []).map((d, i) => ({
        name: d.name,
        color: DIV_COLORS[i % DIV_COLORS.length],
        teams: Object.entries(data.users).filter(([_, u]) => u.division === d.slug)
      }));
  groups.forEach(g => g.teams.sort((a, b) => (data.points[b[0]] || 0) - (data.points[a[0]] || 0)));

  const renderDivision = (teams, title, color) => {
    return `
      <div>
        <h3 class="text-lg font-bold mb-3 ${color}">${title}</h3>
        <div class="space-y-3">
          ${teams.map(([pin, u]) => `
            <div class="bg-aew-card rounded-xl border border-gray-800 p-4">
              <div class="flex justify-between items-center mb-2">
                <span class="min-w-0">
                  <span class="font-semibold ${u.purged ? 'line-through text-red-400/80' : ''}" title="Owner: ${teamOwnerLabel(pin)}">${teamDisplayName(pin)}</span>
                  ${u.purged ? '<span class="ml-2 text-[10px] font-bold tracking-wide text-red-400 border border-red-500/60 rounded px-1.5 py-0.5">PURGED</span>' : ''}
                  ${!u.purged && teamDisplayName(pin) !== teamOwnerLabel(pin) ? `<span class="block text-[10px] text-gray-500" title="Owner: ${teamOwnerLabel(pin)}">${teamOwnerLabel(pin)}</span>` : ''}
                </span>
                <span class="text-sm text-gray-400">${u.purged ? 'PURGED' : ((u.roster || []).length + '/' + u.maxRoster)} • ${data.points[pin] || 0} pts</span>
              </div>
              <div class="flex flex-wrap gap-1.5">
                ${(u.roster || []).slice().sort((a, b) => getWrestlerPts(b) - getWrestlerPts(a) || a.localeCompare(b)).map(w => {
                  const label = championLabel(w);
                  const gold = label ? 'text-aew-gold border-aew-gold/50 font-semibold' : 'border-gray-700';
                  const badge = label ? ` <span class="text-[9px] opacity-80">${label}</span>` : '';
                  const pts = getWrestlerPts(w);
                  const blocked = isOnTradeBlock(pin, w);
                  return `<span class="text-xs bg-black/60 border rounded pl-1 pr-2 py-1 ${gold} inline-flex items-center gap-1.5 relative">
                    ${portraitHtml(w, 'h-20 w-20')}
                    <span>${w}${badge}</span>
                    <span class="text-gray-500">${pts}</span>
                    ${blocked ? '<span class="absolute bottom-0.5 right-0.5 text-sm leading-none" title="On trade block">🤝</span>' : ''}
                  </span>`;
                }).join('') || '<span class="text-gray-500 text-sm">Empty roster</span>'}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  };

  el.innerHTML = `
    <div class="mb-4 p-3 bg-aew-card rounded-xl border border-gray-800 text-sm text-gray-300">
      <span class="text-base">🤝</span> = wrestler is on the <strong class="text-white">trade block</strong> (owner is open to trading them). Set this on <strong class="text-white">My Team</strong>.
    </div>
    <div class="grid md:grid-cols-2 gap-8">
      ${groups.map(g => renderDivision(g.teams, g.name, g.color)).join('')}
    </div>
  `;
}

// Sub-tab switching for Transactions
document.addEventListener('click', (e) => {
  if (e.target.id === 'tx-tab-waivers') {
    document.getElementById('tx-waivers-panel')?.classList.remove('hidden');
    document.getElementById('tx-rosters-panel')?.classList.add('hidden');
    e.target.className = 'px-4 py-2 rounded-lg text-sm font-medium bg-aew-red text-white';
    document.getElementById('tx-tab-rosters').className = 'px-4 py-2 rounded-lg text-sm font-medium bg-gray-800 text-gray-300';
  }
  if (e.target.id === 'tx-tab-rosters') {
    document.getElementById('tx-waivers-panel')?.classList.add('hidden');
    document.getElementById('tx-rosters-panel')?.classList.remove('hidden');
    e.target.className = 'px-4 py-2 rounded-lg text-sm font-medium bg-aew-red text-white';
    document.getElementById('tx-tab-waivers').className = 'px-4 py-2 rounded-lg text-sm font-medium bg-gray-800 text-gray-300';
    renderLeagueRosters();
  }
});



// ---------- Trades ----------

function renderCommishTradeQueue() {
  const el = document.getElementById('commish-trade-queue');
  if (!el) return;
  if (!data.users[currentUser]?.isCommissioner) {
    el.innerHTML = '';
    return;
  }
  const list = (data.pendingTrades || []).filter(t =>
    t.status === 'accepted_by_player' || t.status === 'accepted' || t.status === 'pending'
  );
  if (!list.length) {
    el.innerHTML = '<p class="text-gray-500 text-sm">No trades waiting</p>';
    return;
  }
  el.innerHTML = list.map(t => {
    const a = data.users[t.from_pin]?.name || t.from_pin;
    const b = data.users[t.to_pin]?.name || t.to_pin;
    const ready = t.status !== 'pending';
    const label = ready ? 'Both owners accepted — approve or veto' : 'Offer sent — other owner has not accepted in the system yet';
    const tid = String(t.id).replace(/'/g, "\\'");
    return `<div class="border border-gray-700 rounded-lg p-3 mb-2">
      <p class="font-semibold">${a} ↔ ${b}</p>
      <p class="text-sm text-gray-300">${a} sends: ${(t.offering || []).join(', ') || '—'}</p>
      <p class="text-sm text-gray-300">${b} sends: ${(t.requesting || []).join(', ') || '—'}</p>
      <p class="text-xs ${ready ? 'text-aew-gold' : 'text-gray-500'} mt-1">${label}</p>
      <div class="flex gap-2 mt-2">
        <button type="button" onclick="resolveTrade('${tid}', true)" class="bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold px-3 py-1.5 rounded-lg">Approve</button>
        <button type="button" onclick="resolveTrade('${tid}', false)" class="bg-red-700 hover:bg-red-600 text-white text-sm px-3 py-1.5 rounded-lg">Veto</button>
      </div>
    </div>`;
  }).join('');
}


function paintCommishTradeNotice() {
  const waiting = (data.pendingTrades || []).filter(t =>
    t.status === 'accepted_by_player' || t.status === 'accepted' || t.status === 'pending'
  );
  const isCommish = !!(currentUser && data.users[currentUser]?.isCommissioner);
  let el = document.getElementById('commish-trade-standings');
  if (!el) {
    const host = document.getElementById('tab-standings');
    if (host) {
      el = document.createElement('div');
      el.id = 'commish-trade-standings';
      host.insertBefore(el, host.firstChild);
    }
  }
  if (!el) return;
  if (!isCommish || !waiting.length) {
    el.className = 'hidden';
    el.innerHTML = '';
    return;
  }
  el.className = 'mb-4 p-3 rounded-xl border border-aew-gold/50 bg-aew-gold/10';
  el.innerHTML = '<p class="font-bold text-aew-gold mb-1">Trades need your approval</p>' +
    waiting.map(t => {
      const a = (data.users[t.from_pin] && data.users[t.from_pin].name) || t.from_pin;
      const b = (data.users[t.to_pin] && data.users[t.to_pin].name) || t.to_pin;
      const tid = String(t.id).replace(/'/g, "\\'");
      return '<div class="text-sm text-gray-200 mb-2">' + a + ' ↔ ' + b +
        '<div class="text-xs text-gray-400">' + a + ' sends ' + ((t.offering||[]).join(', ')||'—') +
        ' · ' + b + ' sends ' + ((t.requesting||[]).join(', ')||'—') + '</div>' +
        '<button type="button" class="mt-1 bg-emerald-600 text-white text-xs font-bold px-3 py-1 rounded" onclick="resolveTrade(\'' + tid + '\', true)">Approve</button> ' +
        '<button type="button" class="mt-1 bg-red-700 text-white text-xs px-3 py-1 rounded" onclick="resolveTrade(\'' + tid + '\', false)">Veto</button></div>';
    }).join('');
}

async function loadTrades() {
  const { data: trades } = await window.supabaseClient
    .from('trades')
    .select('*')
    .in('status', ['pending', 'accepted_by_player', 'accepted']);
  data.pendingTrades = trades || [];
  updateTradeBanner();
  try { renderCommishTradeQueue(); } catch (e) {}
  try { paintCommishTradeNotice(); } catch (e) {}
}

function updateTradeBanner() {
  const banner = document.getElementById('pending-trades-banner');
  const text = document.getElementById('pending-trades-text');
  if (!banner || !text) return;

  const mine = (data.pendingTrades || []).filter(t => t.to_pin === currentUser);
  if (mine.length === 0) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  const fromNames = mine.map(t => data.users[t.from_pin]?.name || t.from_pin).join(', ');
  text.textContent = `You have ${mine.length} pending trade offer${mine.length > 1 ? 's' : ''} from ${fromNames}`;
}

async function proposeTrade(toPin, offering, requesting) {
  if (!offering.length || !requesting.length) {
    alert('Select at least one wrestler on each side');
    return;
  }
  const { error } = await window.supabaseClient.from('trades').insert({
    from_pin: currentUser,
    to_pin: toPin,
    offering,
    requesting,
    status: 'pending'
  });
  if (error) {
    alert('Failed to submit trade: ' + error.message);
    return;
  }
  alert('Trade offer sent!');
  await loadTrades();
}


async function notifyTradeUpdate(toPin, message) {
  if (!toPin || !message) return;
  try {
    const { error } = await window.supabaseClient.rpc('send_team_notification', {
      p_token: getSessionToken() || '',
      p_target: toPin,
      p_message: message
    });
    if (error) console.error('Trade notify error:', error);
  } catch (e) {
    console.error('Trade notify error:', e);
  }
}

async function resolveTrade(tradeId, accept) {
  if (isReadOnlyViewer && isReadOnlyViewer()) { alert('View only'); return; }
  const trade = (data.pendingTrades || []).find(t => String(t.id) === String(tradeId));
  if (!trade) {
    alert('Trade not found (may have already been resolved). Refresh and try again.');
    return;
  }

  // Player accepting → moves to "accepted_by_player" (needs commissioner approval)
  // Commissioner approving → actually executes the swap
  // Anyone rejecting / vetoing → closes it

  const isCommish = data.users[currentUser]?.isCommissioner;

  if (accept) {
    if (isCommish && (trade.status === 'accepted_by_player' || trade.status === 'accepted' || trade.status === 'pending')) {
      // Commissioner final approval → execute the swap
      const fromUser = data.users[trade.from_pin];
      const toUser = data.users[trade.to_pin];
      if (!fromUser || !toUser) return alert('Team data missing');

      fromUser.roster = (fromUser.roster || []).filter(w => !trade.offering.includes(w));
      fromUser.roster.push(...trade.requesting);

      toUser.roster = (toUser.roster || []).filter(w => !trade.requesting.includes(w));
      toUser.roster.push(...trade.offering);

      if (fromUser.roster.length > fromUser.maxRoster || toUser.roster.length > toUser.maxRoster) {
        alert('Trade would put a team over roster limit. Vetoed for safety.');
        await window.supabaseClient.from('trades')
          .update({ status: 'vetoed', resolved_at: new Date().toISOString() })
          .eq('id', tradeId);
        await loadTrades();
        renderLeagueRosters();
        return;
      }

      await saveTeamRoster(trade.from_pin, fromUser.roster);
      await saveTeamRoster(trade.to_pin, toUser.roster);

      await window.supabaseClient.from('trades')
        .update({ status: 'accepted', resolved_at: new Date().toISOString() })
        .eq('id', tradeId);

      await loadTrades();
      await loadAllData();
      renderLeagueRosters();
      updateTradeBanner();
      const fromNameA = data.users[trade.from_pin]?.name || trade.from_pin;
      const toNameA = data.users[trade.to_pin]?.name || trade.to_pin;
      const descA = `Giving: ${(trade.offering || []).join(', ')} | Requesting: ${(trade.requesting || []).join(', ')}`;
      await notifyTradeUpdate(trade.from_pin, `RED ALERT: Your trade with ${toNameA} was APPROVED.\n${descA}\nRosters have been updated.`);
      await notifyTradeUpdate(trade.to_pin, `RED ALERT: Your trade with ${fromNameA} was APPROVED.\n${descA}\nRosters have been updated.`);
      alert('Trade approved. Both sides notified. Rosters updated.');
      return;
    }

    // Regular player accepting → needs commissioner OK
    let { error: accErr } = await window.supabaseClient.from('trades')
      .update({ status: 'accepted_by_player' })
      .eq('id', tradeId);
    if (accErr) {
      const retry = await window.supabaseClient.from('trades')
        .update({ status: 'accepted' })
        .eq('id', tradeId);
      accErr = retry.error;
    }
    if (accErr) {
      alert('Accept did not save: ' + accErr.message + '\nTell Devin — the trade is still pending.');
      return;
    }

    await loadTrades();
    renderLeagueRosters();
    updateTradeBanner();
    const toNameP = data.users[currentUser]?.name || currentUser;
    const descP = `Giving: ${(trade.offering || []).join(', ')} | Requesting: ${(trade.requesting || []).join(', ')}`;
    await notifyTradeUpdate(trade.from_pin, `RED ALERT: ${toNameP} accepted your trade offer. It is waiting for commissioner approval.\n${descP}`);
    const commishPins = Object.entries(data.users).filter(([, u]) => u && u.isCommissioner).map(([p]) => p);
    for (const cp of commishPins) {
      if (cp === currentUser) continue;
      await notifyTradeUpdate(cp, `RED ALERT: TRADE NEEDS YOUR APPROVAL\n${toNameP} accepted a trade.\n${data.users[trade.from_pin]?.name || trade.from_pin} ↔ ${data.users[trade.to_pin]?.name || trade.to_pin}\n${descP}\nOpen Commissioner → Trades waiting for you.`);
    }
    alert('You accepted the trade. It now needs commissioner (Devin) approval. The other player has been notified.');
    return;
  }

  // Reject or Veto
  const newStatus = isCommish ? 'vetoed' : 'rejected';
  await window.supabaseClient.from('trades')
    .update({ status: newStatus, resolved_at: new Date().toISOString() })
    .eq('id', tradeId);

  const fromName = data.users[trade.from_pin]?.name || trade.from_pin;
  const toName = data.users[trade.to_pin]?.name || trade.to_pin;
  const offerDesc = `Giving: ${(trade.offering || []).join(', ')} | Requesting: ${(trade.requesting || []).join(', ')}`;

  if (isCommish) {
    // Notify both parties of veto
    await notifyTradeUpdate(trade.from_pin, `RED ALERT: Your trade with ${toName} was VETOED by the commissioner.\n${offerDesc}`);
    await notifyTradeUpdate(trade.to_pin, `RED ALERT: The trade between you and ${fromName} was VETOED by the commissioner.\n${offerDesc}`);
  } else {
    // Notify the proposer that it was rejected
    await notifyTradeUpdate(trade.from_pin, `RED ALERT: ${toName} DECLINED your trade offer.\n${offerDesc}`);
  }

  await loadTrades();
  renderLeagueRosters();
  updateTradeBanner();
  alert(isCommish ? 'Trade vetoed. Both sides have been notified.' : 'Trade declined. The other player has been notified.');
}


function closeTradeOverlay() {
  document.getElementById('trade-overlay')?.remove();
}

function showCounterTradeModal(tradeId) {
  if (typeof isReadOnlyViewer === 'function' && isReadOnlyViewer()) {
    alert('View only');
    return;
  }
  const trade = (data.pendingTrades || []).find(t => String(t.id) === String(tradeId));
  if (!trade) {
    alert('Trade not found');
    return;
  }
  if (trade.to_pin !== currentUser) {
    alert('Only the receiving team can counter this offer.');
    return;
  }

  const originPin = trade.from_pin;
  const origin = data.users[originPin];
  const me = data.users[currentUser];
  if (!origin || !me) return;

  const myRoster = me.roster || [];
  const theirRoster = origin.roster || [];

  closeTradeOverlay();
  const overlay = document.createElement('div');
  overlay.id = 'trade-overlay';
  overlay.className = 'fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4';
  overlay.innerHTML = `
    <div class="bg-aew-card border border-gray-700 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5">
      <h3 class="text-lg font-bold text-aew-gold mb-1">Counter Trade</h3>
      <p class="text-sm text-gray-400 mb-4">Original offer from <strong class="text-white">${origin.name}</strong> is declined and replaced by your counter.</p>
      <div class="grid sm:grid-cols-2 gap-4 mb-4">
        <div>
          <p class="text-sm font-semibold mb-2">You give (your roster)</p>
          <div class="space-y-1 max-h-48 overflow-y-auto" id="counter-my-list">
            ${myRoster.map(w => `
              <label class="flex items-center gap-2 text-sm bg-black/40 rounded px-2 py-1.5 cursor-pointer">
                <input type="checkbox" class="counter-give" value="${w.replace(/"/g, '&quot;')}" />
                <span>${w}</span>
              </label>`).join('') || '<p class="text-gray-500 text-sm">Empty roster</p>'}
          </div>
        </div>
        <div>
          <p class="text-sm font-semibold mb-2">You want (from ${origin.name})</p>
          <div class="space-y-1 max-h-48 overflow-y-auto" id="counter-their-list">
            ${theirRoster.map(w => `
              <label class="flex items-center gap-2 text-sm bg-black/40 rounded px-2 py-1.5 cursor-pointer">
                <input type="checkbox" class="counter-want" value="${w.replace(/"/g, '&quot;')}" />
                <span>${w}</span>
              </label>`).join('') || '<p class="text-gray-500 text-sm">Empty roster</p>'}
          </div>
        </div>
      </div>
      <div class="flex gap-2 justify-end">
        <button type="button" id="counter-cancel" class="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded-lg text-sm">Cancel</button>
        <button type="button" id="counter-submit" class="bg-aew-gold text-black font-bold px-4 py-2 rounded-lg text-sm">Send Counter</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#counter-cancel').onclick = closeTradeOverlay;
  overlay.onclick = (e) => { if (e.target === overlay) closeTradeOverlay(); };
  overlay.querySelector('#counter-submit').onclick = async () => {
    const giving = [...overlay.querySelectorAll('.counter-give:checked')].map(el => el.value);
    const wanting = [...overlay.querySelectorAll('.counter-want:checked')].map(el => el.value);
    if (!giving.length || !wanting.length) {
      alert('Select at least one wrestler on each side.');
      return;
    }
    await submitCounterTrade(tradeId, originPin, giving, wanting);
  };
}

async function submitCounterTrade(originalTradeId, originPin, giving, wanting) {
  // Close original as countered, notify, open new offer the other way
  try {
    await window.supabaseClient.from('trades')
      .update({ status: 'countered', resolved_at: new Date().toISOString() })
      .eq('id', originalTradeId);

    const { error } = await window.supabaseClient.from('trades').insert({
      from_pin: currentUser,
      to_pin: originPin,
      offering: giving,
      requesting: wanting,
      status: 'pending'
    });
    if (error) throw error;

    const myName = data.users[currentUser]?.name || currentUser;
    const desc = `Counter — they offer: ${giving.join(', ')} | they want: ${wanting.join(', ')}`;
    await notifyTradeUpdate(
      originPin,
      `RED ALERT: ${myName} COUNTERED your trade.\nYour original offer is closed.\nNew offer: ${desc}`
    );

    closeTradeOverlay();
    await loadTrades();
    renderLeagueRosters();
    updateTradeBanner();
    alert('Counter sent. The other team has been notified.');
  } catch (e) {
    alert('Counter failed: ' + (e.message || e));
  }
}

window.resolveTrade = resolveTrade;
window.showCounterTradeModal = showCounterTradeModal;

function showTradeModal(toPin) {
  const toUser = data.users[toPin];
  const fromUser = data.users[currentUser];
  if (!toUser || !fromUser) return;

  // Simple prompt-based for now (can be upgraded to a nicer modal later)
  const myRoster = (fromUser.roster || []).join('\n');
  const theirRoster = (toUser.roster || []).join('\n');

  const offeringStr = prompt(
    `TRADE WITH ${toUser.name}\n\nYour roster:\n${myRoster}\n\nEnter the wrestler(s) YOU are offering (comma separated):`
  );
  if (offeringStr === null) return;
  const offering = offeringStr.split(',').map(s => s.trim()).filter(Boolean);

  const requestingStr = prompt(
    `Their roster:\n${theirRoster}\n\nEnter the wrestler(s) you want FROM them (comma separated):`
  );
  if (requestingStr === null) return;
  const requesting = requestingStr.split(',').map(s => s.trim()).filter(Boolean);

  // Basic validation
  for (const w of offering) {
    if (!(fromUser.roster || []).includes(w)) {
      alert(`You don't have "${w}" on your roster`);
      return;
    }
  }
  for (const w of requesting) {
    if (!(toUser.roster || []).includes(w)) {
      alert(`${toUser.name} doesn't have "${w}"`);
      return;
    }
  }

  proposeTrade(toPin, offering, requesting);
}

// Enhance renderLeagueRosters to include Propose Trade buttons and pending trade review
const _origRenderLeagueRosters = typeof renderLeagueRosters === 'function' ? renderLeagueRosters : null;

renderLeagueRosters = function() {
  const el = document.getElementById('league-rosters-view');
  if (!el) return;

  const setup = getDivisionSetup();
  const east = Object.entries(data.users)
    .filter(([_, u]) => Number(setup.count) === 1 ? (u.division && !u.readOnly) : u.division === 'east')
    .sort((a, b) => (data.points[b[0]] || 0) - (data.points[a[0]] || 0));

  const west = Object.entries(data.users)
    .filter(([_, u]) => Number(setup.count) === 1 ? false : u.division === 'west')
    .sort((a, b) => (data.points[b[0]] || 0) - (data.points[a[0]] || 0));

  // Pending trades involving current user
  const isCommish = data.users[currentUser]?.isCommissioner;
  const incoming = (data.pendingTrades || []).filter(t => 
    isCommish ? (t.status === 'accepted_by_player' || t.status === 'accepted' || t.status === 'pending' || t.to_pin === currentUser) : t.to_pin === currentUser
  );
  const outgoing = (data.pendingTrades || []).filter(t => t.from_pin === currentUser);

  let pendingHtml = '';
  if (incoming.length || outgoing.length) {
    pendingHtml = `<div class="mb-6 space-y-3">
      <h3 class="font-bold text-aew-gold">Pending Trades</h3>`;
    incoming.forEach(t => {
      const fromName = data.users[t.from_pin]?.name || t.from_pin;
      const isCommish = data.users[currentUser]?.isCommissioner;
      const waitingForCommish = t.status === 'accepted_by_player' || t.status === 'accepted' || (isCommish && t.status === 'pending');

      let buttons = '';
      const tid = String(t.id).replace(/'/g, "\\'");
      if (isCommish && waitingForCommish) {
        buttons = `
          <button type="button" onclick="resolveTrade('${tid}', true)" class="bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold px-4 py-1.5 rounded-lg">Approve Trade</button>
          <button type="button" onclick="resolveTrade('${tid}', false)" class="bg-red-700 hover:bg-red-600 text-white text-sm px-4 py-1.5 rounded-lg">Veto</button>`;
      } else if (!waitingForCommish && t.to_pin === currentUser) {
        buttons = `
          <button type="button" onclick="resolveTrade('${tid}', true)" class="bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold px-4 py-1.5 rounded-lg">Accept</button>
          <button type="button" onclick="resolveTrade('${tid}', false)" class="bg-gray-700 hover:bg-gray-600 text-white text-sm px-4 py-1.5 rounded-lg">Decline</button>
          <button type="button" onclick="showCounterTradeModal('${tid}')" class="bg-aew-gold text-black text-sm font-bold px-4 py-1.5 rounded-lg">Counter</button>`;
      } else if (waitingForCommish) {
        buttons = `<span class="text-xs text-aew-gold">Waiting for commissioner approval...</span>`;
      }

      pendingHtml += `
        <div class="bg-aew-card border border-aew-gold/40 rounded-xl p-4">
          <div class="text-sm mb-2"><span class="font-semibold">${fromName}</span> offers:</div>
          <div class="text-sm text-gray-300 mb-1">Giving you: <span class="text-white">${(t.offering || []).join(', ')}</span></div>
          <div class="text-sm text-gray-300 mb-3">Wants from you: <span class="text-white">${(t.requesting || []).join(', ')}</span></div>
          <div class="flex gap-2 items-center">${buttons}</div>
        </div>`;
    });
    outgoing.forEach(t => {
      const toName = data.users[t.to_pin]?.name || t.to_pin;
      pendingHtml += `
        <div class="bg-aew-card border border-gray-700 rounded-xl p-4 opacity-80">
          <div class="text-sm text-gray-400">You offered to <span class="text-white">${toName}</span> (waiting for response)</div>
          <div class="text-xs text-gray-500 mt-1">Giving: ${(t.offering || []).join(', ')} • Requesting: ${(t.requesting || []).join(', ')}</div>
        </div>`;
    });
    pendingHtml += `</div>`;
  }

  const renderDivision = (teams, title, color) => {
    return `
      <div>
        <h3 class="text-lg font-bold mb-3 ${color}">${title}</h3>
        <div class="space-y-3">
          ${teams.map(([pin, u]) => {
            const isMe = pin === currentUser;
            const sameDiv = data.users[currentUser]?.division === u.division;
            const isPurged = !!u.purged;
            const canTrade = !isMe && (sameDiv || isSharedRosterPool()) && !!u.division && !isPurged;
            const nm = teamDisplayName(pin);
            return `
            <div class="bg-aew-card rounded-xl border ${isPurged ? 'border-red-900/60' : 'border-gray-800'} p-4 ${isPurged ? 'opacity-80' : ''}">
              <div class="flex justify-between items-center mb-2">
                <span class="min-w-0">
                  <span class="font-semibold ${isPurged ? 'line-through text-red-400/80' : ''}" title="Owner: ${teamOwnerLabel(pin)}">${nm}${isMe ? ' (you)' : ''}</span>
                  ${isPurged ? '<span class="ml-2 text-[10px] font-bold tracking-wide text-red-400 border border-red-500/60 rounded px-1.5 py-0.5 align-middle">PURGED</span>' : ''}
                </span>
                <div class="flex items-center gap-2">
                  <span class="text-sm text-gray-400">${isPurged ? '0/0' : ((u.roster || []).length + '/' + u.maxRoster)} • ${data.points[pin] || 0} pts</span>
                  ${canTrade ? `<button onclick="showTradeModal('${pin}')" class="text-xs bg-gray-700 hover:bg-gray-600 px-2 py-1 rounded">Propose Trade</button>` : ''}
                </div>
              </div>
              <div class="flex flex-wrap gap-1.5">
                ${(u.roster || []).slice().sort((a, b) => getWrestlerPts(b) - getWrestlerPts(a) || a.localeCompare(b)).map(w => {
                  const label = championLabel(w);
                  const gold = label ? 'text-aew-gold border-aew-gold/50 font-semibold' : 'border-gray-700';
                  const badge = label ? ` <span class="text-[9px] opacity-80">${label}</span>` : '';
                  const pts = getWrestlerPts(w);
                  const blocked = isOnTradeBlock(pin, w);
                  return `<span class="text-xs bg-black/60 border rounded pl-1 pr-2 py-1 ${gold} inline-flex items-center gap-1.5 relative">
                    ${portraitHtml(w, 'h-20 w-20')}
                    <span>${w}${badge}</span>
                    <span class="text-gray-500">${pts}</span>
                    ${blocked ? '<span class="absolute bottom-0.5 right-0.5 text-sm leading-none" title="On trade block">🤝</span>' : ''}
                  </span>`;
                }).join('') || '<span class="text-gray-500 text-sm">Empty roster</span>'}
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
    `;
  };

  const myDiv = data.users[currentUser]?.division;
  // isCommish already declared above
  let divisionHtml = '';
  if (isSingleDivision()) {
    divisionHtml = renderDivision(east, '', '');
  } else if (isCommish) {
    divisionHtml = `
      <div class="grid md:grid-cols-2 gap-8">
        ${(getDivisionSetup().names || []).map((d, i) => renderDivision(
          Object.entries(data.users).filter(([_, u]) => u.division === d.slug).sort((a, b) => (data.points[b[0]] || 0) - (data.points[a[0]] || 0)),
          d.name,
          DIV_COLORS[i % DIV_COLORS.length]
        )).join('')}
      </div>`;
  } else {
    const names = getDivisionSetup().names || [];
    const i = names.findIndex(n => n.slug === myDiv);
    const list = Object.entries(data.users).filter(([_, u]) => u.division === myDiv)
      .sort((a, b) => (data.points[b[0]] || 0) - (data.points[a[0]] || 0));
    divisionHtml = renderDivision(list, names[i]?.name || divisionLabel(myDiv), DIV_COLORS[Math.max(0, i) % DIV_COLORS.length]);
  }

  el.innerHTML = pendingHtml + divisionHtml;
};

// Make resolveTrade available globally for the onclick handlers
window.resolveTrade = resolveTrade;
window.showTradeModal = showTradeModal;



// Shown once after logging in with a PIN that is still the team's public ID.
// Server rule (aew_new_pin_problem) rejects any team's ID, owner name or team
// name, ignoring case, spaces and symbols. Keep PIN_RULE_TEXT in sync with it.
const PIN_RULE_TEXT = '4\u201310 letters or numbers, and not any team\u2019s ID, team name or owner name.';
function pinProblemText(res, fallback) {
  if (res && res.code === 'public_pin') return 'That PIN is a team ID, team name or owner name that other league members can see. Please pick a private PIN.';
  return (res && res.message) || fallback;
}
function nudgePinChange() {
  if (!currentUser || isReadOnlyViewer()) return;
  if (confirm('Your PIN is also your team\u2019s ID in the app, so other league members can see it.\n\nPlease pick a new private PIN. Go to My Team \u2192 Change Your PIN now?')) {
    try { showTab('myteam'); } catch (e) {}
    setTimeout(() => document.getElementById('new-pin-input')?.focus(), 200);
  }
}

async function changePin() {
  const newPin = (document.getElementById('new-pin-input')?.value || '').trim().toLowerCase();
  const confirmPin = (document.getElementById('confirm-pin-input')?.value || '').trim().toLowerCase();
  const msg = document.getElementById('change-pin-msg');
  const say = (t, cls) => { if (msg) { msg.textContent = t; msg.className = 'text-sm mt-2 ' + cls; } };
  if (guardReadOnly('change a PIN')) return;

  if (!newPin || newPin.length < 4 || newPin.length > 10 || !/^[a-z0-9]+$/.test(newPin)) return say('PIN must be ' + PIN_RULE_TEXT, 'text-red-400');
  if (newPin !== confirmPin) return say('PINs do not match', 'text-red-400');
  const token = getSessionToken();
  if (!token) return say('Your login has expired. Log out and log in again.', 'text-red-400');

  const { data: res, error } = await window.supabaseClient.rpc('change_my_pin', { p_token: token, p_new_pin: newPin });
  if (error) return say(isAuthRpcMissing(error) ? LOGIN_RPC_MISSING_MSG : 'Error changing PIN: ' + (error.message || error), 'text-red-400');
  if (!res || !res.ok) return say(pinProblemText(res, 'Could not change the PIN.'), res && res.code === 'same_pin' ? 'text-yellow-400' : 'text-red-400');

  document.getElementById('new-pin-input').value = '';
  document.getElementById('confirm-pin-input').value = '';
  say('PIN changed. Use the new PIN next time you log in. Other devices logged in as you were signed out.', 'text-emerald-400');
  alert('Your PIN has been changed.\n\nRemember it \u2014 nobody else can see it, not even the commissioner.');
}



// ---------- Champions ----------
async function loadChampions() {
  try {
    const { data: rows, error } = await window.supabaseClient.from('champions').select('*');
    if (error) {
      console.error('Champions load error:', error);
      data.champions = {};
      data.championsList = [];
      return;
    }
    data.champions = {};
    data.championsList = rows || [];

    const shortLabels = {
      'AEW World Championship': 'World',
      "AEW Women's World Championship": "Women's",
      'AEW TBS Championship': 'TBS',
      'AEW TNT Championship': 'TNT',
      'AEW International Championship': 'Intl',
      'AEW Continental Championship': 'Cont',
      'AEW National Championship': 'Nat',
      'AEW World Tag Team Championship': 'Tag',
      'AEW World Trios Championship': 'Trios',
      "AEW Women's World Tag Team Championship": "WTag",
      'AEW Women\'s World Tag Team Championship': 'WTag'
    };

    (rows || []).forEach(r => {
      if (!r.wrestler || !r.wrestler.trim()) return;
      const label = shortLabels[r.title] || 'Champ';
      r.wrestler.split(',').map(n => n.trim()).filter(Boolean).forEach(name => {
        data.champions[name.toLowerCase()] = label;
      });
    });
    console.log('Champions loaded:', data.champions);
  } catch (e) {
    console.error('Champions exception:', e);
    data.champions = {};
    data.championsList = [];
  }
}

function isChampion(name) {
  return !!(data.champions && data.champions[name.toLowerCase().trim()]);
}
function championLabel(name) {
  return (data.champions && data.champions[name.toLowerCase().trim()]) || null;
}

function renderChampionsEditor() {
  const el = document.getElementById('champions-editor');
  if (!el) return;
  const list = data.championsList || [];
  if (list.length === 0) {
    el.innerHTML = '<p class="text-gray-500 text-sm">No titles loaded. Run the champions SQL first.</p>';
    return;
  }
  el.innerHTML = list.map(c => `
    <div class="flex items-center gap-3">
      <span class="text-sm text-gray-400 w-48 shrink-0">${c.title}</span>
      <input type="text" data-title="${c.title}" value="${c.wrestler || ''}" 
             class="flex-1 bg-black border border-gray-700 rounded-lg px-3 py-1.5 text-sm champion-input"
             placeholder="Champion name" />
    </div>
  `).join('');
}

async function saveChampions() {
  const inputs = document.querySelectorAll('.champion-input');
  const msg = document.getElementById('champions-msg');
  try {
    const updates = Array.from(inputs).map(input => ({
      title: input.dataset.title,
      wrestler: input.value.trim()
    }));
    const { error } = await window.supabaseClient.rpc('save_champions', {
      p_token: getSessionToken() || '',
      p_updates: updates
    });
    if (error) throw error;
    await loadChampions();
  await loadWrestlerPoints();
  await loadPortraits();
  await loadFantasyChampion();
  await updateDraftScheduleBanner();
  // pending alerts checked in enterApp
    if (msg) { msg.textContent = 'Champions saved'; msg.className = 'text-sm mt-2 text-emerald-400'; }
    // Re-render any open views
    if (currentUser) {
      renderMyTeam();
      renderLeagueRosters();
    }
  } catch (err) {
    if (msg) { msg.textContent = 'Error: ' + err.message; msg.className = 'text-sm mt-2 text-red-400'; }
  }
}



function renderWaiverFOStatus() {
  const el = document.getElementById('fo-waiver-status');
  if (!el || !currentUser) return;

  const held = data.foreignObjects?.[currentUser] || [];
  const disrupter = held.find(fo => fo.id === 'waiver_disrupter');
  const waiverBank = held.find(fo => fo.id === 'waiver_bank');

  if (!disrupter && !waiverBank) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }

  el.classList.remove('hidden');
  let html = '';

  if (disrupter) {
    html += `
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <div class="font-semibold text-aew-gold text-sm">You hold: Waiver Disrupter</div>
          <div class="text-xs text-gray-400">Cash in before the deadline to force every other player in your division to fail their first claim.</div>
        </div>
        <button id="activate-disrupter-btn" class="bg-aew-gold text-black font-bold text-sm px-4 py-2 rounded-lg whitespace-nowrap">
          Activate Disrupter
        </button>
      </div>`;
  }
  if (waiverBank) {
    html += `
      <div class="mt-2 text-sm text-gray-300">
        You also hold <span class="text-aew-gold font-semibold">Waiver In The Bank</span> (can drop + add outside normal waiver periods).
      </div>`;
  }
  el.innerHTML = html;

  document.getElementById('activate-disrupter-btn')?.addEventListener('click', activateWaiverDisrupter);
}

async function activateWaiverDisrupter() {
  if (!confirm('Activate Waiver Disrupter? Every other player in your division will fail their first waiver claim this period.')) return;

  const pin = currentUser;
  const list = data.foreignObjects?.[pin] || [];
  const idx = list.findIndex(fo => fo.id === 'waiver_disrupter');
  if (idx === -1) return alert('You do not hold a Waiver Disrupter');

  // Remove FO from this player
  const foRow = list[idx];
  // Delete from DB - find by pin + type
  await window.supabaseClient.from('foreign_objects')
    .delete()
    .eq('pin', pin)
    .eq('fo_type', 'waiver_disrupter');

  list.splice(idx, 1);
  if (list.length === 0) delete data.foreignObjects[pin];
  else data.foreignObjects[pin] = list;

  // Set a flag in settings so processWaivers knows
  const div = data.users[pin]?.division;
  await window.supabaseClient.from('settings').upsert({
    key: 'waiver_disrupter_' + div,
    value: pin  // who activated it
  });

  alert('Waiver Disrupter activated for the ' + (div || '').toUpperCase() + ' division. Other players will fail their first claim.');
  renderWaiverFOStatus();
}



// ---------- Award / manage Foreign Objects (Commissioner) ----------
async function awardForeignObject() {
  const pin = document.getElementById('fo-award-player')?.value;
  const type = document.getElementById('fo-award-type')?.value;
  if (!pin || !type) return alert('Select a player and a Foreign Object');

  const { error } = await window.supabaseClient.from('foreign_objects').insert({
    pin,
    fo_type: type,
    banked: FO_TYPES[type]?.bankable !== false,
    awarded_at: new Date().toISOString()
  });
  if (error) return alert('Error awarding FO: ' + error.message);

  // Refresh local data
  if (!data.foreignObjects[pin]) data.foreignObjects[pin] = [];
  data.foreignObjects[pin].push({
    id: type,
    name: FO_TYPES[type]?.name || type,
    banked: FO_TYPES[type]?.bankable !== false,
    awardedAt: new Date().toISOString()
  });

  renderForeignObjects();
  renderScoreInputs();
  populateEditRosterSelect();
  renderFantasyChampSelect();
  renderWaiverReports();
  const scoreEvent = document.getElementById('score-event');
  if (scoreEvent && scoreEvent.options.length <= 1) {
    const events = ['Dynamite', 'Collision', 'Rampage', 'PPV / Special', 'Foreign Object', 'Other'];
    events.forEach(e => {
      const opt = document.createElement('option');
      opt.value = e;
      opt.textContent = e;
      scoreEvent.appendChild(opt);
    });
  }
  alert(`Awarded ${FO_TYPES[type]?.name || type} to ${data.users[pin]?.name || pin}`);
}

function fillActivateFOTypes() {
  const pinSel = document.getElementById('fo-activate-player');
  const typeSel = document.getElementById('fo-activate-type');
  if (!typeSel) return;
  const pin = pinSel ? pinSel.value : '';
  const list = (pin && data.foreignObjects && data.foreignObjects[pin]) ? data.foreignObjects[pin] : [];
  if (!pin) {
    typeSel.innerHTML = '<option value="">Select a player first...</option>';
    return;
  }
  if (!list.length) {
    typeSel.innerHTML = '<option value="">No FO held by this player</option>';
    return;
  }
  typeSel.innerHTML = '<option value="">Select FO to activate / clear...</option>' +
    list.map(fo => {
      const id = fo.id || fo.fo_type;
      const label = (fo.name || id) + (fo.banked ? ' (banked)' : '');
      return '<option value="' + String(id).replace(/"/g, '&quot;') + '">' + label + '</option>';
    }).join('');
}

async function removeHeldFO(pin, foType) {
  if (!pin || !foType) return { ok: false, error: 'missing' };
  const { error } = await window.supabaseClient.from('foreign_objects')
    .delete()
    .eq('pin', pin)
    .eq('fo_type', foType);
  if (error) return { ok: false, error: error.message };
  const list = data.foreignObjects[pin] || [];
  data.foreignObjects[pin] = list.filter(fo => fo.id !== foType);
  if (!data.foreignObjects[pin].length) delete data.foreignObjects[pin];
  return { ok: true };
}

function foLog(msg) {
  const log = document.getElementById('fo-activate-log');
  if (!log) return;
  const row = document.createElement('div');
  row.textContent = msg;
  log.prepend(row);
}

function lastPlacePin(division) {
  const rows = Object.entries(data.users || {})
    .filter(([p, u]) => u && u.division === division && !u.purged);
  rows.sort((a, b) => (data.points[a[0]] || 0) - (data.points[b[0]] || 0));
  return rows[0] ? rows[0][0] : null;
}

async function addTeamPoints(pin, delta) {
  const cur = data.points[pin] || 0;
  const next = cur + delta;
  await window.supabaseClient.from('teams').update({ points: next, last_delta: delta }).eq('pin', pin);
  data.points[pin] = next;
  if (data.users[pin]) data.users[pin].lastDelta = delta;
}

async function applyWheelSegment(pin, result) {
  const u = data.users[pin];
  if (!u) throw new Error('No player');
  const div = u.division;
  if (result.effect === 'points') {
    await addTeamPoints(pin, result.value);
    return (u.name || pin) + ' +' + result.value + ' points';
  }
  if (result.effect === 'roster9') {
    // +1 spot on top of the season's roster size (8 + 1 = 9 until a season sets another size)
    const bonus = getSeasonRosterSpots() + 1;
    const { error } = await window.supabaseClient.from('teams').update({ max_roster: bonus }).eq('pin', pin);
    if (error) throw new Error('Could not set roster size to ' + bonus + ': ' + (error.message || error));
    u.maxRoster = bonus;
    return (u.name || pin) + ' roster size set to ' + bonus + '. Commissioner can add the extra name under Edit Team Rosters.';
  }
  if (result.effect === 'steal5') {
    const others = Object.entries(data.users)
      .filter(([p, x]) => p !== pin && x.division === div && !x.purged);
    for (const [p] of others) await addTeamPoints(p, -5);
    const gain = 5 * others.length;
    await addTeamPoints(pin, gain);
    return (u.name || pin) + ' stole 5 from each of ' + others.length + ' teams (+' + gain + ')';
  }
  return (u.name || pin) + ' wheel: ' + (result.label || '');
}

function fillActivateFOExtra() {
  const extra = document.getElementById('fo-activate-extra');
  if (!extra) return;
  const pin = document.getElementById('fo-activate-player')?.value;
  const type = document.getElementById('fo-activate-type')?.value;
  extra.innerHTML = '';
  if (!pin || !type) return;
  const u = data.users[pin] || {};
  if (type === 'wheel') {
    extra.innerHTML = '<p>Spins the Wheel of Boom for <strong>' + (u.name || pin) + '</strong> and applies +points / roster 9 / steal 5 automatically.</p>';
    return;
  }
  if (type === 'forced_trade') {
    const others = Object.entries(data.users).filter(([p, x]) => p !== pin && x.division && (x.division === u.division || isSharedRosterPool()) && !x.purged);
    extra.innerHTML =
      '<label class="block text-xs text-gray-400 mb-1">Take from</label>' +
      '<select id="fo-ft-target" class="w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm mb-2">' +
      '<option value="">Target team...</option>' +
      others.map(([p, x]) => '<option value="' + p + '">' + (x.name || p) + '</option>').join('') +
      '</select>' +
      '<select id="fo-ft-take" class="w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm mb-2"><option value="">Wrestler to take...</option></select>' +
      '<select id="fo-ft-give" class="w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm mb-2">' +
      '<option value="">Wrestler to give...</option>' +
      (u.roster || []).map(w => '<option value="' + w.replace(/"/g, '&quot;') + '">' + w + '</option>').join('') +
      '</select>';
    extra.querySelector('#fo-ft-target')?.addEventListener('change', (e) => {
      const t = data.users[e.target.value];
      const sel = extra.querySelector('#fo-ft-take');
      if (!sel) return;
      sel.innerHTML = '<option value="">Wrestler to take...</option>' +
        ((t && t.roster) || []).map(w => '<option value="' + w.replace(/"/g, '&quot;') + '">' + w + '</option>').join('');
    });
    return;
  }
  if (type === 'waiver_bank') {
    const fa = getAvailableWrestlers(u.division);
    extra.innerHTML =
      '<p class="mb-2 text-xs">Instant pickup. Ignores waiver order.</p>' +
      '<select id="fo-wb-add" class="w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm mb-2">' +
      '<option value="">Add wrestler...</option>' +
      fa.map(n => '<option value="' + n.replace(/"/g, '&quot;') + '">' + n + '</option>').join('') +
      '</select>' +
      '<select id="fo-wb-drop" class="w-full bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm mb-2">' +
      '<option value="">Drop wrestler...</option>' +
      (u.roster || []).map(w => '<option value="' + w.replace(/"/g, '&quot;') + '">' + w + '</option>').join('') +
      '</select>';
    return;
  }
  if (type === 'ppv_week') {
    extra.innerHTML = '<p>Next scored show uses <strong>PPV points</strong> for ' + (u.name || pin) + ' even if it is TV.</p>';
    return;
  }
  if (type === 'waiver_disrupter') {
    extra.innerHTML = '<p>Marks this player to fire the Waiver Disrupter on the next waiver run.</p>';
    return;
  }
}

async function activateForeignObject() {
  if (typeof isReadOnlyViewer === 'function' && isReadOnlyViewer()) {
    alert('View only');
    return;
  }
  const pin = document.getElementById('fo-activate-player')?.value;
  const type = document.getElementById('fo-activate-type')?.value;
  if (!pin || !type) {
    alert('Select the player, then their Foreign Object');
    return;
  }
  const name = data.users[pin]?.name || pin;
  const foName = FO_TYPES[type]?.name || type;
  const sb = window.supabaseClient;
  try {
    if (type === 'wheel') {
      if (!confirm('Spin Wheel of Boom for ' + name + ' and apply the result now?')) return;
      const randomIndex = Math.floor(Math.random() * WHEEL_SEGMENTS.length);
      const result = WHEEL_SEGMENTS[randomIndex];
      const msg = await applyWheelSegment(pin, result);
      foLog(msg);
      alert(msg);
    } else if (type === 'forced_trade') {
      const target = document.getElementById('fo-ft-target')?.value;
      const take = document.getElementById('fo-ft-take')?.value;
      const give = document.getElementById('fo-ft-give')?.value;
      if (!target || !take || !give) return alert('Pick the other team, who to take, and who to give');
      if (!confirm('Force trade: ' + name + ' gives ' + give + ' for ' + take + '?')) return;
      const a = (data.users[pin].roster || []).filter(w => w !== give);
      a.push(take);
      const b = (data.users[target].roster || []).filter(w => w !== take);
      b.push(give);
      await sb.from('teams').update({ roster: a }).eq('pin', pin);
      await sb.from('teams').update({ roster: b }).eq('pin', target);
      data.users[pin].roster = a;
      data.users[target].roster = b;
      foLog('Forced trade: ' + name + ' got ' + take + ', sent ' + give);
    } else if (type === 'waiver_bank') {
      const add = document.getElementById('fo-wb-add')?.value;
      const drop = document.getElementById('fo-wb-drop')?.value;
      if (!add || !drop) return alert('Pick who to add and who to drop');
      if (!confirm(name + ' drops ' + drop + ' for ' + add + ' now?')) return;
      const roster = (data.users[pin].roster || []).filter(w => w !== drop);
      roster.push(add);
      await sb.from('teams').update({ roster }).eq('pin', pin);
      data.users[pin].roster = roster;
      foLog('Waiver In The Bank: ' + name + ' +' + add + ' / -' + drop);
    } else if (type === 'ppv_week') {
      if (!confirm('Next show ' + name + ' scores at PPV rates?')) return;
      await sb.from('settings').upsert({ key: 'ppv_week_pin', value: pin });
      foLog('PPV Week armed for ' + name);
    } else if (type === 'waiver_disrupter') {
      if (!confirm('Arm Waiver Disrupter for ' + name + ' on the next waiver run?')) return;
      await sb.from('settings').upsert({ key: 'waiver_disrupter_pin', value: pin });
      foLog('Waiver Disrupter armed for ' + name);
    } else {
      return alert('Unknown FO');
    }
    const res = await removeHeldFO(pin, type);
    if (!res.ok) alert('Effect applied but could not clear the held FO: ' + res.error);
    renderForeignObjects();
    if (typeof renderStandings === 'function') renderStandings();
    if (typeof renderMyTeam === 'function') renderMyTeam();
  } catch (e) {
    alert('FO failed: ' + (e.message || e));
  }
}

function renderForeignObjects() {
  // Populate player selects
  const players = Object.entries(data.users)
    .filter(([_, u]) => u.division)
    .map(([pin, u]) => ({ pin, name: u.name, division: u.division }));

  ['fo-award-player', 'fo-activate-player'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = '<option value="">Select player...</option>' +
      players.map(p => `<option value="${p.pin}">${p.name} (${p.division})</option>`).join('');
    if (current) sel.value = current;
  });

  // Currently held list
  const heldEl = document.getElementById('fo-held-list');
  if (heldEl) {
    const entries = [];
    Object.entries(data.foreignObjects || {}).forEach(([pin, list]) => {
      const u = data.users[pin];
      if (!u) return;
      (list || []).forEach(fo => {
        entries.push(`<div class="flex justify-between items-center gap-2 text-sm">
          <span>${u.name}</span>
          <span class="text-aew-gold">${fo.name || fo.id}${fo.banked ? ' (banked)' : ''}</span>
          <button type="button" class="fo-clear-held text-[10px] bg-red-800 hover:bg-red-700 text-white font-bold px-2 py-0.5 rounded" data-pin="${pin}" data-fo="${fo.id || fo.fo_type}">Clear</button>
        </div>`);
      });
    });
    heldEl.innerHTML = entries.length ? entries.join('') : '<p class="text-gray-500 text-sm">None awarded yet</p>';
  }
  fillActivateFOTypes();
}

// ---------- Draft pick bell ----------
// A short ring-bell "ding ding ding" plays once on every client viewing the Draft tab
// whenever a new pick lands (manual or autopick). The sound is synthesized with the
// Web Audio API (no audio files). Front-end only; all failures are swallowed so audio
// can never break the draft. Mute is remembered in localStorage (default: sound on).
const DRAFT_BELL_MUTE_KEY = 'aew_draft_bell_muted';
const DRAFT_BELL_STALE_MS = 90000; // seen the board this recently, or resync silently (no catch-up dings)
let draftBellCtx = null;
let draftBellUnlocked = false;
const draftBellSeen = {}; // division -> { maxId, at }

function isDraftBellMuted() {
  try { return localStorage.getItem(DRAFT_BELL_MUTE_KEY) === '1'; } catch (e) { return false; }
}

// Schedules the bell strikes on any (Offline)AudioContext. Every strike is a few
// inharmonic metal partials with fast attack + exponential decay, plus a tiny
// "clank" burst. Peak level is kept modest (~0.3 before the safety limiter).
function scheduleBellDings(ctx, dest, t0, dings) {
  const n = dings || 3, gap = 0.3, f0 = 700;
  const partials = [[1, 1.0, 1.1], [2.01, 0.55, 0.8], [2.74, 0.4, 0.6], [3.93, 0.22, 0.4], [5.43, 0.12, 0.25]]; // ratio, level, decay seconds
  const out = ctx.createGain(); out.gain.value = 0.3; out.connect(dest);
  for (let i = 0; i < n; i++) {
    const t = t0 + i * gap, last = i === n - 1;
    partials.forEach(([r, lvl, dec]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f0 * r;
      const d = last ? dec * 1.4 : dec * 0.55; // earlier dings are damped so they stay distinct
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(lvl * 0.5, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + d + 0.05);
    });
    const len = Math.floor(ctx.sampleRate * 0.03), buf = ctx.createBuffer(1, len, ctx.sampleRate), ch = buf.getChannelData(0);
    for (let k = 0; k < len; k++) ch[k] = (Math.random() * 2 - 1) * Math.pow(1 - k / len, 3);
    const ns = ctx.createBufferSource(), ng = ctx.createGain(), hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 2500; ng.gain.value = 0.25;
    ns.buffer = buf; ns.connect(hp); hp.connect(ng); ng.connect(out); ns.start(t);
  }
}

function getDraftBellCtx() {
  if (draftBellCtx) return draftBellCtx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  draftBellCtx = new AC();
  return draftBellCtx;
}

// Browsers only allow sound after a tap/click/key press, so create + resume the audio
// context on the first one (login counts) and play one silent sample (needed on iOS).
function unlockDraftBell() {
  try {
    const ctx = getDraftBellCtx();
    if (!ctx) return;
    const p = ctx.resume && ctx.resume();
    if (p && p.catch) p.catch(() => {});
    const b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource();
    s.buffer = b; s.connect(ctx.destination); s.start(0);
    draftBellUnlocked = true;
  } catch (e) { /* audio blocked or unsupported: stay silent */ }
}
['pointerdown', 'touchend', 'click', 'keydown'].forEach(evt => {
  document.addEventListener(evt, () => { if (!draftBellUnlocked) unlockDraftBell(); }, { capture: true, passive: true });
});

// preview=true: one soft ding (used when someone un-mutes). Never throws.
function playDraftBell(preview) {
  try {
    if (isDraftBellMuted() && !preview) return;
    const ctx = getDraftBellCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended' && ctx.resume) { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); }
    const lim = ctx.createDynamicsCompressor(); // safety limiter
    lim.connect(ctx.destination);
    scheduleBellDings(ctx, lim, ctx.currentTime + 0.02, preview ? 1 : 3);
  } catch (e) { /* audio blocked or unsupported: stay silent */ }
}

// Called every time the Draft tab loads a division's picks. Rings once when a pick
// we haven't seen yet has landed. First look at a board, or a long gap since the
// last look (backgrounded phone, other tab), just records the picks silently.
function checkDraftBell(division, picks) {
  try {
    if (!isInDraftRoom()) return;
    const maxId = (picks || []).reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    const now = Date.now(), seen = draftBellSeen[division];
    if (!seen || now - seen.at > DRAFT_BELL_STALE_MS) { draftBellSeen[division] = { maxId, at: now }; return; }
    seen.at = now;
    if (maxId > seen.maxId) { seen.maxId = maxId; playDraftBell(); } // several picks at once = one ding
  } catch (e) { console.warn('draft bell', e); }
}

function updateDraftBellToggle() {
  const b = document.getElementById('draft-bell-toggle');
  if (!b) return;
  const muted = isDraftBellMuted();
  b.textContent = muted ? '\uD83D\uDD07' : '\uD83D\uDD0A';
  b.title = muted ? 'Pick bell is muted. Tap to turn it on' : 'Pick bell is on. Tap to mute';
  b.setAttribute('aria-label', b.title);
}
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest && e.target.closest('#draft-bell-toggle');
  if (!b) return;
  const wasMuted = isDraftBellMuted();
  try { localStorage.setItem(DRAFT_BELL_MUTE_KEY, wasMuted ? '0' : '1'); } catch (err) {}
  updateDraftBellToggle();
  if (wasMuted) { unlockDraftBell(); playDraftBell(true); }
});
document.addEventListener('DOMContentLoaded', updateDraftBellToggle);
if (document.readyState !== 'loading') updateDraftBellToggle();


// Wire into commissioner render
const _origRenderCommFO = typeof renderCommissioner === 'function' ? renderCommissioner : null;



// ---------- Draft Room ----------
// Draft rounds = roster spots per team (settings 'roster_spots', default 8). The
// database function make_draft_pick() reads the same setting.

async function loadDraftState(division) {
  const { data: draft } = await window.supabaseClient.from('drafts').select('*').eq('division', division).maybeSingle();
  const { data: picks } = await window.supabaseClient.from('draft_picks').select('*').eq('division', division).order('pick_number');
  return { draft: draft || null, picks: picks || [] };
}

async function loadAutopick(pin) {
  const { data } = await window.supabaseClient.from('draft_autopicks').select('ranked').eq('pin', pin).maybeSingle();
  return data?.ranked || [];
}

// ----- Target List (the autopick list) -----
// The textbox #autopick-list IS the list (one name per line, best first). The red
// "Target" button on each draft-pool tile adds that wrestler's exact pool name to the
// bottom of the textbox and saves through saveAutopickList() (same path as the Save
// button); "Targeted" + tap removes him. Only the logged-in owner's own list.
const targetKey = (n) => String(n || '').toLowerCase().trim(); // same match rule as make_draft_pick
function canTargetNow() { return !!currentUser && !isReadOnlyViewer() && !!document.getElementById('autopick-list'); }
function getTargetLines() {
  return (document.getElementById('autopick-list')?.value || '').split('\n').map(l => l.trim()).filter(Boolean);
}
function isTargeted(name) { const k = targetKey(name); return getTargetLines().some(l => targetKey(l) === k); }
function targetBtnHtml(w) {
  if (!canTargetNow()) return '';
  const on = isTargeted(w);
  return `<button type="button" class="draft-target-btn ${targetBtnClass(on)}" data-name="${String(w).replace(/"/g, '&quot;')}" aria-pressed="${on}">${on ? 'Targeted' : 'Target'}</button>`;
}
function targetBtnClass(on) {
  return 'shrink-0 min-w-[4.25rem] px-2 py-1 rounded text-[10px] leading-tight font-bold uppercase tracking-wide border ' +
    (on ? 'border-red-600 text-red-400 bg-transparent' : 'border-red-600 bg-red-600 hover:bg-red-500 text-white');
}
/** One compact draft-pool tile: photo | name over "Total Points Scored Last Season: N" | Target. */
function draftPoolTileHtml(w, { cls = '', attrs = '' } = {}) {
  const nm = String(w).replace(/"/g, '&quot;');
  const pts = getDraftPts(w) || 0;
  return `<div class="${cls} text-left px-1.5 py-1 rounded bg-black/50 border border-gray-800 flex items-center gap-2 min-w-0" ${attrs} data-name="${nm}">` +
    portraitHtml(w, 'h-9 w-9') +
    `<div class="min-w-0 flex-1 leading-tight">` +
      `<span class="truncate block text-[13px] font-medium" title="${nm}">${w}</span>` +
      `<span class="truncate block text-[10px] text-gray-500" title="Total Points Scored Last Season: ${pts}">Total Points Scored Last Season: <span class="font-mono text-gray-300">${pts}</span></span>` +
    `</div>` +
    targetBtnHtml(w) +
  `</div>`;
}
function refreshTargetButtons() {
  const on = new Set(getTargetLines().map(targetKey));
  document.querySelectorAll('.draft-target-btn').forEach(b => {
    const t = on.has(targetKey(b.dataset.name));
    b.textContent = t ? 'Targeted' : 'Target';
    b.className = 'draft-target-btn ' + targetBtnClass(t);
    b.setAttribute('aria-pressed', String(t));
  });
  renderTargetListVisual();
}
function moveArrayItem(arr, from, to) {
  if (!Array.isArray(arr)) return arr;
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) return arr;
  const [item] = arr.splice(from, 1);
  arr.splice(to, 0, item);
  return arr;
}
function wireReorderList(container, itemSelector, onDropIndex) {
  if (!container) return;
  let dragFrom = null;
  container.querySelectorAll(itemSelector).forEach(row => {
    row.setAttribute('draggable', 'true');
    row.addEventListener('dragstart', (e) => {
      dragFrom = parseInt(row.getAttribute('data-idx'), 10);
      row.classList.add('opacity-50');
      try { e.dataTransfer.setData('text/plain', String(dragFrom)); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
    });
    row.addEventListener('dragend', () => row.classList.remove('opacity-50'));
    row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('bg-aew-gold/10'); });
    row.addEventListener('dragleave', () => row.classList.remove('bg-aew-gold/10'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('bg-aew-gold/10');
      const to = parseInt(row.getAttribute('data-idx'), 10);
      const from = dragFrom;
      dragFrom = null;
      if (isNaN(from) || isNaN(to) || from === to) return;
      onDropIndex(from, to);
    });
  });
}
// ----- Visual Target List (tiles with photo + points, waiver-style move controls) -----
// Shows the same lines as the hidden #autopick-list textbox, in the same order. Every
// change writes the textbox back (one name per line, best first) and saves through the
// same saveAutopickList() path, so the stored format in draft_autopicks.ranked is unchanged.
let targetListTaken = new Set(); // drafted wrestlers in this owner's division (shown as "Drafted")
function targetListCanEdit() { return !!currentUser && !isReadOnlyViewer(); }
function setTargetLines(lines) {
  const ta = document.getElementById('autopick-list');
  if (ta) ta.value = lines.join('\n');
}
function targetListTileHtml(name, i, n, canEdit) {
  const nm = escHtml(name);
  let pts = 0;
  try { pts = getDraftPts(name) || 0; } catch (e) { pts = 0; }
  const drafted = targetListTaken.has(targetKey(name));
  const btn = 'px-2 py-1 text-xs bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-30 disabled:cursor-default';
  const controls = canEdit ? '<div class="flex items-center gap-1 shrink-0">' +
      '<button type="button" class="target-move ' + btn + '" data-idx="' + i + '" data-dir="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move ' + nm + ' up" title="Move up">&#9650;</button>' +
      '<button type="button" class="target-move ' + btn + '" data-idx="' + i + '" data-dir="1" ' + (i === n - 1 ? 'disabled' : '') + ' aria-label="Move ' + nm + ' down" title="Move down">&#9660;</button>' +
      '<button type="button" class="target-remove px-2 py-1 text-sm text-red-400 font-bold border border-red-800 rounded hover:bg-red-900/30" data-idx="' + i + '" aria-label="Remove ' + nm + ' from Your Target List" title="Remove">&#10005;</button>' +
    '</div>' : '';
  let pic = '';
  try { pic = portraitHtml(name, 'h-9 w-9'); } catch (e) { pic = ''; }
  return '<div class="target-item flex items-center gap-2 px-1.5 py-1 rounded bg-black/50 border border-gray-800 min-w-0 ' + (canEdit ? 'sm:cursor-grab' : '') + '" data-idx="' + i + '">' +
    (canEdit ? '<span class="hidden sm:inline text-gray-500 leading-none select-none" title="Drag to reorder">&#10303;</span>' : '') +
    '<span class="shrink-0 min-w-[2rem] text-center text-[11px] font-bold text-aew-gold bg-aew-gold/10 border border-aew-gold/30 rounded px-1 py-0.5">#' + (i + 1) + '</span>' +
    pic +
    '<div class="min-w-0 flex-1 leading-tight">' +
      '<span class="truncate block text-[13px] font-medium" title="' + nm + '">' + nm + (drafted ? ' <span class="text-[10px] text-gray-500 italic">(Drafted)</span>' : '') + '</span>' +
      '<span class="truncate block text-[10px] text-gray-500"><span class="hidden sm:inline">Total Points Scored </span>Last Season: <span class="font-mono text-gray-300">' + pts + '</span></span>' +
    '</div>' +
    controls +
  '</div>';
}
function renderTargetListVisual() {
  const el = document.getElementById('target-list-visual');
  if (!el) return;
  const lines = getTargetLines();
  const canEdit = targetListCanEdit();
  if (!lines.length) {
    el.innerHTML = '<p class="text-sm text-gray-500 text-center py-4 border border-dashed border-gray-800 rounded-lg">No targets yet &mdash; tap <strong class="text-red-400">Target</strong> on wrestlers in the pool below to build your list.</p>';
    return;
  }
  el.innerHTML = (canEdit && lines.length > 1 ? '<p class="text-[11px] text-gray-500 mb-1">Use &#9650; &#9660; to move. On a computer you can also drag a wrestler onto another.</p>' : '') +
    lines.map((w, i) => targetListTileHtml(w, i, lines.length, canEdit)).join('');
  if (!canEdit) return;
  const commit = (lines2) => { setTargetLines(lines2); refreshTargetButtons(); queueTargetSave(); };
  el.querySelectorAll('.target-move').forEach(b => b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (guardReadOnly('change a target list')) return;
    const cur = getTargetLines();
    const i = parseInt(b.dataset.idx, 10), j = i + parseInt(b.dataset.dir, 10);
    if (isNaN(i) || j < 0 || j >= cur.length) return;
    moveArrayItem(cur, i, j);
    commit(cur);
  }));
  el.querySelectorAll('.target-remove').forEach(b => b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (guardReadOnly('change a target list')) return;
    const cur = getTargetLines();
    const i = parseInt(b.dataset.idx, 10);
    if (isNaN(i) || i < 0 || i >= cur.length) return;
    cur.splice(i, 1);
    commit(cur);
  }));
  wireReorderList(el, '.target-item', (from, to) => {
    if (guardReadOnly('change a target list')) return;
    const cur = getTargetLines();
    if (from < 0 || to < 0 || from >= cur.length || to >= cur.length) return;
    moveArrayItem(cur, from, to);
    commit(cur);
  });
}

let targetSaveChain = Promise.resolve();
function queueTargetSave() {
  // Saves run one after another; each reads the textbox when it runs, so the last one wins.
  targetSaveChain = targetSaveChain.then(() => saveAutopickList()).catch(() => {});
  return targetSaveChain;
}
function toggleTarget(name) {
  if (guardReadOnly('build a target list')) return;
  const ta = document.getElementById('autopick-list');
  if (!ta || !currentUser) return;
  const lines = getTargetLines();
  const k = targetKey(name);
  const i = lines.findIndex(l => targetKey(l) === k);
  if (i >= 0) lines.splice(i, 1); else lines.push(name); // exact pool spelling, at the bottom
  ta.value = lines.join('\n');
  refreshTargetButtons();
  queueTargetSave();
}
function wireTargetButtons(root) {
  (root || document).querySelectorAll('.draft-target-btn').forEach(b => {
    // Never let a Target tap reach the tile (which selects a pick during the draft)
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggleTarget(b.dataset.name); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.setAttribute('draggable', 'false');
    b.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
  });
}

async function saveAutopickList() {
  if (guardReadOnly('save a target list')) return;
  const text = document.getElementById('autopick-list')?.value || '';
  const ranked = text.split('\n').map(l => l.trim()).filter(Boolean);
  const { error } = await window.supabaseClient.rpc('save_draft_autopicks', {
    p_token: getSessionToken() || '',
    p_ranked: ranked
  });
  const msg = document.getElementById('autopick-msg');
  if (error) {
    if (msg) { msg.textContent = 'Error: ' + error.message; msg.className = 'text-sm mt-2 text-red-400'; }
  } else {
    if (msg) { msg.textContent = 'Target list saved (' + ranked.length + ' name' + (ranked.length === 1 ? '' : 's') + ')'; msg.className = 'text-sm mt-2 text-emerald-400'; }
  }
}

function getSnakePin(order, pickIndex) {
  // pickIndex is 0-based overall pick
  const n = order.length;
  if (n === 0) return null;
  const round = Math.floor(pickIndex / n); // 0-based round
  const pos = pickIndex % n;
  if (round % 2 === 0) {
    return order[pos]; // forward
  } else {
    return order[n - 1 - pos]; // reverse
  }
}

async function randomizeDivisions() {
  if (guardReadOnly('randomize divisions')) return;
  const n = Math.max(2, Math.min(8, parseInt(document.getElementById('div-rand-count')?.value, 10) || 2));
  let names = (document.getElementById('div-rand-names')?.value || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  while (names.length < n) names.push('Division ' + (names.length + 1));
  names = names.slice(0, n);
  // slugs compatible with existing east/west
  const slugs = names.map((nm, i) => {
    const s = nm.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || ('div' + (i + 1));
    if (s === 'east_coast' || s === 'east') return 'east';
    if (s === 'west_coast' || s === 'west') return 'west';
    return s;
  });

  const teams = Object.entries(data.users).filter(([pin, u]) => pin && pin !== 'doublej');
  if (teams.length < n) {
    alert('Need at least as many teams as divisions.');
    return;
  }
  // Fisher-Yates
  for (let i = teams.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [teams[i], teams[j]] = [teams[j], teams[i]];
  }
  const buckets = slugs.map((slug, i) => ({ slug, name: names[i], pins: [] }));
  teams.forEach((t, i) => buckets[i % n].pins.push(t[0]));

  const lines = buckets.map(b =>
    b.name + ' (' + b.slug + '): ' + b.pins.map(p => data.users[p]?.name || p).join(', ')
  );
  if (!confirm('Assign divisions like this?\n\n' + lines.join('\n\n'))) return;

  const msg = document.getElementById('div-rand-msg');
  try {
    for (const b of buckets) {
      for (const pin of b.pins) {
        const { error } = await window.supabaseClient.from('teams').update({ division: b.slug }).eq('pin', pin);
        if (error) throw error;
        if (data.users[pin]) data.users[pin].division = b.slug;
      }
    }
    await window.supabaseClient.from('settings').upsert({
      key: 'division_names',
      value: JSON.stringify(buckets.map(b => ({ slug: b.slug, name: b.name })))
    });
    if (msg) { msg.textContent = 'Divisions saved.'; msg.className = 'text-sm text-emerald-400'; }
    renderStandings();
    alert('Divisions randomized and saved.\n\n' + lines.join('\n'));
  } catch (e) {
    if (msg) { msg.textContent = 'Failed: ' + (e.message || e); msg.className = 'text-sm text-red-400'; }
    alert('Could not save divisions: ' + (e.message || e));
  }
}

// ----- Draft room presence (absent owners get autopicked) -----
// An owner is "in the draft room" while their Draft tab is open; that client
// writes a heartbeat every DRAFT_HEARTBEAT_MS. Other clients judge presence by
// whether the heartbeat value CHANGED within DRAFT_ABSENT_GRACE_MS of their own
// clock, so device clock differences don't matter and a quick page refresh
// (a few seconds without heartbeats) is not treated as absent.
const DRAFT_HEARTBEAT_MS = 5000;
const DRAFT_ABSENT_GRACE_MS = 15000;
const DRAFT_ABSENT_CHECK_MS = 4000;
const draftPresenceSeen = {}; // pin -> { value, seenAt } (local clock)
let absentAutopickRunning = false;
// Absent-check safety: this browser only judges another owner absent from presence
// data it read moments ago, while it has been running normally the whole time.
// If this tab was paused/backgrounded, the computer slept, or the database was slow,
// "I haven't seen a heartbeat" says nothing about the owner, so the 15-second
// watch starts over for everyone instead.
const DRAFT_PRESENCE_MAX_AGE_MS = 4000;  // presence read older than this = too old to judge
const DRAFT_PRESENCE_GAP_MS = 9000;      // longer than this between reads = we were paused
let draftPresenceRefreshedAt = 0;        // local time of the last successful presence read
let draftPresenceResetPending = false;   // set by visibility/resume events

function restartDraftAbsentWatch() {
  const now = Date.now();
  Object.keys(draftPresenceSeen).forEach(pin => { draftPresenceSeen[pin].seenAt = now; });
}
let lastDraftBoardSig = '';

function isInDraftRoom() {
  return !!currentUser && document.querySelector('.nav-btn.active')?.dataset?.tab === 'draft';
}

async function heartbeatDraftPresence() {
  if (!currentUser || !window.supabaseClient) return;
  if (isReadOnlyViewer() || !isInDraftRoom()) return;
  try {
    await window.supabaseClient.from('settings').upsert({
      key: 'draft_present_' + currentUser,
      value: new Date().toISOString()
    });
  } catch (_) {}
}

async function refreshDraftPresence() {
  const { data: rows, error } = await window.supabaseClient
    .from('settings')
    .select('key, value')
    .like('key', 'draft_present_%');
  if (error) throw error;
  const now = Date.now();
  // Paused, backgrounded, slept or slow since our last read: restart everyone's
  // 15-second watch rather than blame the owners for our own gap.
  if (draftPresenceResetPending || (draftPresenceRefreshedAt && now - draftPresenceRefreshedAt > DRAFT_PRESENCE_GAP_MS)) {
    draftPresenceResetPending = false;
    restartDraftAbsentWatch();
  }
  draftPresenceRefreshedAt = now;
  const byPin = {};
  (rows || []).forEach(r => { byPin[String(r.key).slice('draft_present_'.length)] = r.value || ''; });
  // Track every team (even ones with no row yet) so "never showed up" also ages out
  const pins = new Set([...Object.keys(data.users || {}), ...Object.keys(byPin)]);
  pins.forEach(pin => {
    const value = byPin[pin] || '';
    const prev = draftPresenceSeen[pin];
    if (!prev || prev.value !== value) draftPresenceSeen[pin] = { value, seenAt: now };
  });
}

function isDraftOwnerPresent(pin) {
  if (!pin) return false;
  if (pin === currentUser && isInDraftRoom()) return true;
  const seen = draftPresenceSeen[pin];
  if (!seen) { // not observed yet — start their grace period now
    draftPresenceSeen[pin] = { value: '', seenAt: Date.now() };
    return true;
  }
  // Our presence data is old (tab froze or a query stalled after the read):
  // we can't tell, so treat the owner as present and look again next check.
  if (!draftPresenceRefreshedAt || Date.now() - draftPresenceRefreshedAt > DRAFT_PRESENCE_MAX_AGE_MS) return true;
  return Date.now() - seen.seenAt < DRAFT_ABSENT_GRACE_MS;
}

async function tryAbsentAutopicks() {
  // Runs in every connected (non view-only) client; make_draft_pick() in the
  // database locks the draft row, so only one client's pick lands per slot.
  if (!window.supabaseClient || !currentUser) return;
  if (isReadOnlyViewer()) return;
  if (absentAutopickRunning) return;
  absentAutopickRunning = true;
  try {
    const { data: drafts } = await window.supabaseClient.from('drafts').select('division, status, current_pick');
    // Redraw the Draft tab as soon as any board moves (a pick, pause, resume), so the
    // next owner sees "On the clock ... (you)" within a few seconds instead of waiting
    // for the 30-second refresh.
    const sig = JSON.stringify((drafts || []).map(d => [d.division, d.status, d.current_pick]));
    if (sig !== lastDraftBoardSig) { const first = !lastDraftBoardSig; lastDraftBoardSig = sig; if (!first && isInDraftRoom()) renderDraft(); }
    const active = (drafts || []).filter(d => d.status === 'active').map(d => d.division);
    if (!active.length) return;
    for (const div of active) {
      // Keep going through consecutive absent owners; stop at a present one
      for (let guard = 0; guard < 500; guard++) {
        const { draft } = await loadDraftState(div);
        if (!draft || draft.status !== 'active') break;
        const pickIndex = draft.current_pick || 0;
        const pin = getSnakePin(draft.order_pins || [], pickIndex);
        if (!pin) break;
        // Fresh presence read for THIS decision (never a snapshot from earlier in the loop)
        await refreshDraftPresence();
        if (isDraftOwnerPresent(pin)) break; // owner is in the room — wait for them
        // Autopick exactly the pick we judged. If another browser already made it and
        // the board moved to the next owner, the server refuses (stale_pick) instead of
        // picking for that next owner, who we never checked.
        const ok = await tryAutopick(div, 'absent', pickIndex, pin);
        if (!ok) break; // someone else got there first, owner came back, or nothing to pick
      }
    }
  } catch (e) {
    console.warn('tryAbsentAutopicks', e);
  } finally {
    absentAutopickRunning = false;
  }
}

// Heartbeat + absent check loop (no server: every open client participates)
setInterval(() => { heartbeatDraftPresence(); }, DRAFT_HEARTBEAT_MS);
setInterval(() => { tryAbsentAutopicks(); }, DRAFT_ABSENT_CHECK_MS);

function getLeagueDivisions() {
  const setup = getDivisionSetup();
  if (setup && Array.isArray(setup.names) && setup.names.length) {
    return setup.names.map(n => n.slug);
  }
  const fromTeams = new Set();
  Object.values(data.users || {}).forEach(u => {
    if (u && u.division) fromTeams.add(String(u.division).toLowerCase());
  });
  const slugs = [...fromTeams];
  if (!slugs.length) slugs.push('east', 'west');
  slugs.sort();
  return slugs;
}

function fillDraftDivisionSelect() {
  const sel = document.getElementById('draft-div-select');
  if (!sel) return;
  const slugs = getLeagueDivisions();
  const cur = sel.value;
  sel.innerHTML = slugs.map(s => `<option value="${s}">${divisionLabel(s)}</option>`).join('');
  if (slugs.includes(cur)) sel.value = cur;
}


function draftFightStorageKey(div) {
  return 'draft_fight_url_' + String(div || 'east').toLowerCase();
}

async function loadDraftFightUrl(div) {
  try {
    const { data: row } = await window.supabaseClient
      .from('settings')
      .select('value')
      .eq('key', draftFightStorageKey(div))
      .maybeSingle();
    return (row && row.value) ? String(row.value).trim() : '';
  } catch (_) {
    return '';
  }
}

function applyDraftFightFrame(url) {
  const frame = document.getElementById('draft-fight-frame');
  const open = document.getElementById('draft-fight-open');
  const input = document.getElementById('draft-fight-url');
  const src = url || 'https://www.draftfight.com/create-battle';
  if (frame && frame.getAttribute('src') !== src) frame.src = src;
  if (open) open.href = src;
  if (input && url) input.value = url;
}

async function saveDraftFightUrl() {
  if (guardReadOnly('save a Draft Fight link')) return;
  if (typeof isCommissioner === 'function' && !isCommissioner()) return;
  const div = document.getElementById('draft-div-select')?.value || data.users[currentUser]?.division || getLeagueDivisions()[0] || 'east';
  let url = (document.getElementById('draft-fight-url')?.value || '').trim();
  const msg = document.getElementById('draft-fight-msg');
  if (url && !/^https:\/\/(www\.)?draftfight\.com\//i.test(url)) {
    if (msg) { msg.textContent = 'URL must be a draftfight.com link'; msg.className = 'text-xs mt-1 text-red-400'; }
    return;
  }
  try {
    await window.supabaseClient.from('settings').upsert({
      key: draftFightStorageKey(div),
      value: url || ''
    });
    applyDraftFightFrame(url || 'https://www.draftfight.com/create-battle');
    if (msg) { msg.textContent = url ? 'Saved — everyone in this division will see this fight.' : 'Cleared — default create-battle page.'; msg.className = 'text-xs mt-1 text-emerald-400'; }
  } catch (e) {
    if (msg) { msg.textContent = 'Save failed: ' + (e.message || e); msg.className = 'text-xs mt-1 text-red-400'; }
  }
}

async function renderDraftFightPanel(focusDiv, canSeeAll) {
  const panel = document.getElementById('draft-fight-panel');
  if (!panel) return;
  const commishBox = document.getElementById('draft-fight-commish');
  const isCommish = !!(data.users[currentUser]?.isCommissioner);
  // Commissioner only (Brian, Dec 16): the commissioner shares the Draft Fight watch
  // link with the league himself, so owners never see this panel or load the fight.
  if (!isCommish) {
    panel.classList.add('hidden');
    const f = document.getElementById('draft-fight-frame');
    if (f && f.getAttribute('src')) f.removeAttribute('src');
    return;
  }
  panel.classList.remove('hidden');
  if (commishBox) commishBox.classList.remove('hidden');
  const url = await loadDraftFightUrl(focusDiv);
  applyDraftFightFrame(url || 'https://www.draftfight.com/create-battle');
  const { draft } = await loadDraftState(focusDiv);
  renderDraftFightLock(focusDiv, draft, isCommish);
}

/** Teams that get a slot in this division's draft (not purged, not view-only) */
function draftEligiblePins(div) {
  return Object.entries(data.users || {})
    .filter(([pin, u]) => pin && pin !== 'doublej' && u && !u.readOnly && !u.purged &&
      String(u.division || '').toLowerCase() === String(div || '').toLowerCase())
    .map(([pin]) => pin)
    .sort((a, b) => (data.users[a]?.name || a).localeCompare(data.users[b]?.name || b));
}

function renderDraftFightLock(div, draft, isCommish) {
  const lockedEl = document.getElementById('draft-fight-locked');
  const form = document.getElementById('draft-fight-lock-form');
  if (!lockedEl || !form) return;
  if (isDraftOrderLocked(draft)) {
    lockedEl.innerHTML = `<div class="font-semibold text-aew-gold mb-1">Draft order locked by Draft Fight</div>` +
      `<ol class="list-decimal list-inside space-y-0.5 text-gray-200">${draft.order_pins.map(p => `<li>${data.users[p]?.name || p}</li>`).join('')}</ol>` +
      `<div class="text-[11px] text-gray-500 mt-1">The fight above is replay only now — it does not change the order.</div>`;
    lockedEl.classList.remove('hidden');
    form.classList.add('hidden');
    return;
  }
  lockedEl.innerHTML = `<div class="text-sm text-gray-400">Draft order not set yet. The commissioner runs the Draft Fight and locks its result here.</div>`;
  lockedEl.classList.remove('hidden');
  const canLock = isCommish && !isReadOnlyViewer() && (!draft || !draft.status || draft.status === 'idle');
  form.classList.toggle('hidden', !canLock);
  if (!canLock) return;
  const pins = draftEligiblePins(div);
  const key = div + ':' + pins.join(',');
  if (form.dataset.key === key) return; // keep in-progress choices across refreshes
  form.dataset.key = key;
  const opts = '<option value="">—</option>' + pins.map(p => `<option value="${p}">${data.users[p]?.name || p}</option>`).join('');
  const slots = document.getElementById('draft-fight-slots');
  if (slots) slots.innerHTML = pins.map((_, i) => `
    <label class="flex items-center gap-2 text-sm"><span class="w-14 text-gray-400">Pick ${i + 1}</span>
      <select class="draft-fight-slot flex-1 bg-black border border-gray-700 rounded-lg px-2 py-1.5 text-sm">${opts}</select></label>`).join('')
    || '<p class="text-sm text-red-400">No eligible teams in this division.</p>';
  const msg = document.getElementById('draft-fight-lock-msg');
  if (msg) msg.textContent = '';
}

/** Match pasted Draft Fight result lines to team pins; unknown names (filler fighters) are skipped */
function parseDraftFightResult(text, pins) {
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const keys = pins.map(p => ({ pin: p, names: [data.users[p]?.name, data.users[p]?.teamName, p].filter(Boolean).map(norm) }));
  const order = [], ignored = [];
  String(text || '').split('\n').forEach(raw => {
    const line = norm(raw.replace(/^\s*(pick\s*)?#?\d+\s*[.):\-]?\s*/i, ''));
    if (!line) return;
    let hit = keys.find(k => k.names.includes(line));
    if (!hit) {
      const loose = keys.filter(k => k.names.some(n => n && (` ${line} `).includes(` ${n} `)));
      if (loose.length === 1) hit = loose[0];
    }
    if (hit && !order.includes(hit.pin)) order.push(hit.pin);
    else if (!hit) ignored.push(raw.trim());
  });
  return { order, ignored };
}

function applyDraftFightPaste() {
  const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
  const pins = draftEligiblePins(div);
  const { order, ignored } = parseDraftFightResult(document.getElementById('draft-fight-paste')?.value, pins);
  document.querySelectorAll('.draft-fight-slot').forEach((sel, i) => { sel.value = order[i] || ''; });
  const msg = document.getElementById('draft-fight-lock-msg');
  if (msg) {
    msg.textContent = `Matched ${order.length} of ${pins.length} teams.` + (ignored.length ? ' Ignored: ' + ignored.join(', ') : '');
    msg.className = 'text-xs mt-1 ' + (order.length === pins.length ? 'text-emerald-400' : 'text-amber-400');
  }
}

async function lockDraftFightOrder() {
  if (guardReadOnly('lock the draft order')) return;
  if (!isCommissioner()) return alert('Only the commissioner can lock the draft order.');
  const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
  const pins = draftEligiblePins(div);
  const order = [...document.querySelectorAll('.draft-fight-slot')].map(s => s.value);
  if (!pins.length || order.length !== pins.length || order.some(p => !p)) return alert('Fill every pick slot with the Draft Fight finishing order.');
  if (new Set(order).size !== order.length) return alert('Each team can only appear once.');
  if (!pins.every(p => order.includes(p))) return alert('Order must include every team in this division.');

  const { draft } = await loadDraftState(div);
  if (isDraftOrderLocked(draft)) { renderDraft(); return alert('Order is already locked. It cannot be changed.'); }
  if (draft?.status && draft.status !== 'idle') return alert(`${div.toUpperCase()} draft is ${draft.status}. The order can only be locked before the draft starts.`);
  if (!confirm(`Lock ${div.toUpperCase()} draft order from the Draft Fight?\n\n` +
    order.map((p, i) => `${i + 1}. ${data.users[p]?.name || p}`).join('\n') +
    `\n\nAfter this NOBODY can change it — including the commissioner — until the draft is completed and reset for next season.`)) return;

  let error = null, saved = false;
  if (!draft) {
    ({ error } = await window.supabaseClient.from('drafts').insert({
      division: div, status: 'idle', order_pins: order, order_locked: true, current_pick: 0, updated_at: new Date().toISOString()
    }));
    saved = !error;
  } else {
    // Only applies if still not started and not locked (another tab / server job could have beaten us)
    const res = await window.supabaseClient.from('drafts').update({
      order_pins: order, order_locked: true, current_pick: 0, updated_at: new Date().toISOString()
    }).eq('division', div).or('status.is.null,status.eq.idle').not('order_locked', 'is', true).select('division');
    error = res.error; saved = !error && !!(res.data && res.data.length);
  }
  if (error) return alert('Could not lock order: ' + error.message);
  if (!saved) { renderDraft(); return alert('Order was not saved — the draft was already locked or started. Board refreshed.'); }

  // Keep the replay link with the result if one was pasted
  const url = (document.getElementById('draft-fight-url')?.value || '').trim();
  if (url && /^https:\/\/(www\.)?draftfight\.com\//i.test(url)) {
    try { await window.supabaseClient.from('settings').upsert({ key: draftFightStorageKey(div), value: url }); } catch (_) {}
  }
  alert(`${div.toUpperCase()} draft order locked.`);
  renderDraft();
}

function isDraftOrderLocked(draft) {
  // Order is set and locked only by the commissioner's Draft Fight result
  return !!(draft && draft.order_locked && Array.isArray(draft.order_pins) && draft.order_pins.length);
}

async function generateDraftOrder(division) {
  // Manual shuffle is disabled. Order comes from the commissioner's Draft Fight result.
  alert('Draft order is set by the commissioner running the Draft Fight and locking its result. Once locked, nobody — including the commissioner — can change it.');
}

async function startDraft(division) {
  if (guardReadOnly('start the draft')) return;
  const { data: draft } = await window.supabaseClient.from('drafts').select('*').eq('division', division).maybeSingle();
  if (!isDraftOrderLocked(draft)) return alert('Run the Draft Fight and lock its result first. The locked Draft Fight order is the draft order.');
  if (draft.status === 'active' || draft.status === 'paused') return alert('This draft is already ' + draft.status + '. Use Pause / Resume.');
  if (draft.status === 'complete') return alert('This draft is complete. Set a new schedule date to reset it for next season, then run a new Draft Fight.');
  // Enough wrestlers for every team to fill every roster spot? (warning only)
  try {
    const rounds = getDraftRounds();
    const poolSize = (data.masterRoster || []).length;
    let need = draft.order_pins.length * rounds, scope = 'this division';
    if (isSharedRosterPool()) {
      const { data: all } = await window.supabaseClient.from('drafts').select('division, order_pins');
      need = (all || []).reduce((n, x) => n + ((x.order_pins || []).length * rounds), 0) || need;
      scope = 'the whole league (one shared AEW roster)';
    }
    if (poolSize < need && !confirm(`Heads up: the draft pool has ${poolSize} wrestlers but ${scope} needs ${need} (${rounds} roster spots per team). The draft will run out before every roster is full.\n\nStart anyway?`)) return;
  } catch (e) { console.warn('pool size check', e); }
  // Clear old picks
  await window.supabaseClient.from('draft_picks').delete().eq('division', division);
  await window.supabaseClient.from('drafts').update({
    status: 'active',
    current_pick: 0,
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }).eq('division', division);
  renderDraft();
  tryAbsentAutopicks();
}

async function setDraftStatus(division, status) {
  if (guardReadOnly('pause or resume the draft')) return;
  if (!isCommissioner()) return alert('Only the commissioner can pause or resume the draft.');
  // Pause only a running draft; Resume only a paused one. A finished (or not started)
  // draft is never touched, so a stray click can't reopen a completed draft.
  const from = status === 'active' ? 'paused' : 'active';
  const { data: rows, error } = await window.supabaseClient.from('drafts').update({
    status,
    updated_at: new Date().toISOString()
  }).eq('division', division).eq('status', from).select('division');
  if (error) alert('Could not change the draft: ' + error.message);
  else if (!rows || !rows.length) alert(division.toUpperCase() + ' draft is not ' + (from === 'paused' ? 'paused' : 'running') + ', so there is nothing to ' + (status === 'active' ? 'resume' : 'pause') + '.');
  renderDraft();
  if (status === 'active') tryAbsentAutopicks();
}


// ---------- Draft picks: server-side and atomic ----------
// Every pick goes through the database function make_draft_pick()
// (supabase/migrations/20261018171500_atomic_draft_pick.sql). In one transaction it
// locks the draft, checks it is active, that this is still the current pick, whose
// turn it is (snake order), the PIN, and that the wrestler is in the pool and not
// taken (roster-mode aware); then saves the pick and advances the board. On the
// last pick it also marks the draft complete, writes the final rosters and, when
// every draft is done, zeroes wrestler points. Autopicks: the server chooses the
// wrestler (ranked list, then best available by prior-season / current points).
// There is deliberately NO client-side fallback — if the function is missing,
// picks stop with a "database update needed" message.
const DRAFT_RPC_MISSING_MSG = 'Database update needed: the draft pick function (make_draft_pick) is not installed yet. ' +
  'Picks are paused until the commissioner applies supabase/migrations/20261018171500_atomic_draft_pick.sql in Supabase.';
let draftRpcMissing = false;

function isMissingRpcError(err) {
  if (!err) return false;
  const msg = String(err.message || '') + ' ' + String(err.details || '') + ' ' + String(err.hint || '');
  return err.code === 'PGRST202' || err.code === '42883' || err.status === 404 ||
    /could not find the function|function .*make_draft_pick.* does not exist/i.test(msg);
}

function draftPickErrorMessage(res, division) {
  switch (res && res.code) {
    case 'not_active':
      if (res.status === 'complete') return 'This draft is already complete.';
      if (res.status === 'paused') return 'The draft is paused. Wait for the commissioner to resume it.';
      return 'The draft is not running right now.';
    case 'owner_present': return 'That owner is in the draft room, so no autopick was made for him.';
    case 'stale_pick': return 'That pick was already made — the board has moved on. Refreshed.';
    case 'not_your_turn': return 'It\u2019s not your turn \u2014 you can only pick for your own team. The board has been refreshed.';
    case 'already_taken':
      if (res.taken_in_division && res.taken_in_division !== division) {
        return (res.message || 'That wrestler is already drafted.') + ' (taken in ' + divisionLabel(res.taken_in_division) + ' \u2014 one AEW roster for the whole league). Pick someone else.';
      }
      return (res.message || 'That wrestler is already drafted.') + ' Pick someone else.';
    case 'not_in_pool': return 'That wrestler isn\u2019t in the draft pool.';
    case 'no_wrestler': return 'Choose a wrestler first.';
    case 'bad_pin': return 'Your PIN can\u2019t make draft picks. Log out and back in.';
    case 'bad_session': return 'Your login has expired. Log out and log in again to make picks.';
    case 'reload_required': return 'This page is out of date. Reload the page and log in again.';
    case 'no_order': return 'The draft order isn\u2019t locked yet. The commissioner needs to lock the Draft Fight result.';
    case 'no_draft': return 'There is no draft set up for this division.';
    case 'draft_complete': return 'This draft is already complete.';
    case 'pool_empty': return 'No wrestlers left to pick.';
    default: return (res && res.message) || 'Could not save the pick.';
  }
}

/**
 * Make the current pick. Manual: `wrestler` is the on-the-clock owner's own choice
 * (nobody, the commissioner included, picks for another team).
 * Auto (isAuto): `wrestler` is ignored — the server chooses.
 * expectedPick = the 0-based pick index the caller was looking at; the server rejects
 * the call if the board has moved on. Returns true when this call's pick landed.
 */
async function makeDraftPick(division, wrestler, isAuto = false, expectedPick = null) {
  // Auto picks can run in the background on any client — no popups for them
  const fail = (m) => { if (isAuto) console.log('Autopick skipped:', m); else alert(m); return false; };
  if (isAuto ? isReadOnlyViewer() : guardReadOnly('draft')) return false;
  if (!isAuto && !wrestler) return fail('Choose a wrestler first.');

  let pickIndex = expectedPick;
  if (pickIndex === null || pickIndex === undefined || !isAuto) {
    const { draft } = await loadDraftState(division);
    if (!draft || draft.status !== 'active') return fail('The draft is not running right now.');
    if (pickIndex === null || pickIndex === undefined) pickIndex = draft.current_pick || 0;
    // A manual pick is only for your own team, on your own turn (commissioner included).
    if (!isAuto && getSnakePin(draft.order_pins || [], pickIndex) !== currentUser) {
      renderDraft();
      return fail('It\u2019s not your turn. You can only pick for your own team.');
    }
  }

  const { data: res, error } = await window.supabaseClient.rpc('make_draft_pick', {
    p_division: division,
    p_pick_number: pickIndex + 1,
    p_pin: getSessionToken() || '', // session token (parameter name kept for compatibility)
    p_wrestler: isAuto ? null : wrestler,
    p_is_autopick: !!isAuto
  });
  if (error) {
    if (isMissingRpcError(error)) {
      const first = !draftRpcMissing;
      draftRpcMissing = true;
      if (first) console.error(DRAFT_RPC_MISSING_MSG, error);
      if (!isAuto) alert(DRAFT_RPC_MISSING_MSG);
      if (first) renderDraft();
      return false;
    }
    renderDraft();
    return fail('Could not save pick: ' + error.message);
  }
  draftRpcMissing = false;
  if (!res || !res.ok) {
    renderDraft();
    return fail(draftPickErrorMessage(res, division));
  }

  if (isAuto) console.log('Autopick:', division, '#' + res.pick_number, res.team || '', '\u2192', res.wrestler);
  if (res.completed) {
    // The server already wrote the final rosters (and zeroed points if every draft is done)
    await loadAllData();
    alert(divisionLabel(division) + ' draft complete. Rosters updated.' +
      (res.points_reset ? '\n\nAll drafts complete. Wrestler points reset to 0 for the new season.' : ''));
  }
  renderDraft();
  return true;
}

async function tryAutopick(division, reason = 'absent', expectedPick = null, expectedPin = null) {
  if (isReadOnlyViewer()) return false;
  let pickIndex = expectedPick;
  let pin = expectedPin;
  if (pickIndex === null || pickIndex === undefined || !pin) {
    const { draft } = await loadDraftState(division);
    if (!draft || draft.status !== 'active') return false;
    pickIndex = draft.current_pick || 0;
    pin = getSnakePin(draft.order_pins || [], pickIndex);
  }
  if (!pin) return false;
  if (reason === 'absent') console.log('Owner absent from draft room — autopicking for', data.users[pin]?.name || pin);
  // The server picks: owner's ranked autopick list first, then best available by
  // prior-season points (current points when there are none).
  const ok = await makeDraftPick(division, null, true, pickIndex);
  if (!ok && reason !== 'absent') {
    alert(draftRpcMissing ? DRAFT_RPC_MISSING_MSG : 'Autopick did not go through \u2014 the pick may already have been made or the draft paused. Board refreshed.');
  }
  return ok;
}

async function renderDraft() {
  const statusEl = document.getElementById('draft-status-bar');
  const boardEl = document.getElementById('draft-board');
  const pickArea = document.getElementById('draft-pick-area');
  const commishBox = document.getElementById('draft-commish-controls');
  if (!statusEl) return;

  const isCommish = data.users[currentUser]?.isCommissioner;
  if (commishBox) {
    if (isCommish) commishBox.classList.remove('hidden');
    else commishBox.classList.add('hidden');
  }

  fillDraftDivisionSelect();

  const slugs = getLeagueDivisions();
  const myDiv = (data.users[currentUser]?.division || slugs[0] || 'east').toLowerCase();
  // Owners + read-only-except-doublej: ONLY their division. Commish / doublej can switch.
  const canSeeAllDrafts = isCommish || isReadOnlyViewer();
  const focusDiv = (canSeeAllDrafts
    ? (document.getElementById('draft-div-select')?.value || myDiv)
    : myDiv).toLowerCase();
  const focus = await loadDraftState(focusDiv);
  checkDraftBell(focusDiv, focus.picks);
  let takenNow;
  try { takenNow = await loadDraftTaken(focusDiv, focus.picks); }
  catch (e) { console.warn(e); takenNow = new Set((focus.picks || []).map(p => (p.wrestler || '').toLowerCase().trim())); }
  targetListTaken = new Set(takenNow);

  // Status bar
  const d = focus.draft;
  if (!d) {
    statusEl.innerHTML = '<p class="text-gray-500 text-sm">No draft data. Commissioner needs to set up the draft.</p>';
  } else {
    const orderNames = (d.order_pins || []).map(p => data.users[p]?.name || p).join(' → ');
    statusEl.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="font-bold">${divisionLabel(focusDiv)} Draft</span>
          <span class="ml-2 text-sm px-2 py-0.5 rounded ${d.status === 'active' ? 'bg-emerald-900 text-emerald-300' : d.status === 'complete' ? 'bg-blue-900 text-blue-300' : 'bg-gray-800 text-gray-400'}">${d.status}</span>
        </div>
        <div class="text-sm text-gray-400">Pick ${(d.current_pick || 0) + 1} of ${((d.order_pins || []).length * getDraftRounds()) || '?'}</div>
      </div>
      ${d.scheduled_at ? `<div class="text-sm text-blue-300 mt-2">Scheduled: ${new Date(d.scheduled_at).toLocaleString()}</div>` : ''}
      ${orderNames ? `<div class="text-xs text-gray-500 mt-1">Order: ${orderNames}</div>` : ''}
      ${draftRpcMissing ? `<div class="mt-2 text-sm text-red-300 bg-red-950/60 border border-red-800 rounded p-2">${DRAFT_RPC_MISSING_MSG}</div>` : ''}
    `;
  }

  // Order display for commish
  const orderDisp = document.getElementById('draft-order-display');
  if (orderDisp && d?.order_pins) {
    orderDisp.textContent = 'Current order: ' + d.order_pins.map(p => data.users[p]?.name || p).join(' → ');
  }

  // On the clock
  if (pickArea) {
    if (d?.status === 'active' && d.order_pins?.length) {
      const pin = getSnakePin(d.order_pins, d.current_pick || 0);
      const name = data.users[pin]?.name || pin;
      const isMyTurn = pin === currentUser;
      const available = sortDraftPool(data.masterRoster.filter(w => !takenNow.has(w.toLowerCase().trim())));

      // Only the team on the clock may choose its own pick. The commissioner picks
      // only for his own team, like every owner (league rule: nobody picks for
      // anyone else). Absent owners are handled by the SYSTEM autopick: their
      // uploaded list first, else best available by last season's points.
      const canPick = isMyTurn;
      pickArea.innerHTML = `
        <div class="text-center mb-3">
          <div class="text-sm text-gray-400">On the clock</div>
          <div class="text-2xl font-bold ${isMyTurn ? 'text-aew-gold' : ''}">${name}${isMyTurn ? ' (you)' : ''}</div>
        </div>
        ${canPick ? `
          <div id="draft-drop-zone" class="mb-3 rounded-xl border-2 border-dashed border-aew-gold/50 bg-black/40 px-4 py-4 text-center">
            <div class="text-xs text-gray-400 mb-1">Selected pick</div>
            <div id="draft-selected-label" class="text-lg font-bold text-white min-h-[1.75rem]">Tap a wrestler below (or drag here on desktop)</div>
            <button type="button" id="draft-submit-pick" class="mt-3 w-full sm:w-auto bg-aew-gold text-black font-bold px-8 py-3 rounded-lg text-base disabled:opacity-40 disabled:cursor-not-allowed" disabled>Submit Pick</button>
          </div>
          <input id="draft-pool-filter" type="search" placeholder="Search pool…" class="w-full mb-2 bg-black border border-gray-700 rounded-lg px-3 py-2 text-sm" />
          ${draftPoolSortToggleHtml()}
          <div id="draft-pool-grid" class="max-h-96 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 mb-3">
            ${available.map(w => draftPoolTileHtml(w, { cls: 'draft-pick-btn hover:bg-gray-800 cursor-pointer', attrs: 'draggable="true"' })).join('')}
          </div>
        ` : `<p class="text-center text-gray-500 text-sm">Waiting for ${name} to pick. You can still review the board below.</p>`}
      `;

      wireTargetButtons(pickArea);
      if (canPick) {
        let selected = '';
        const label = document.getElementById('draft-selected-label');
        const submit = document.getElementById('draft-submit-pick');
        const zone = document.getElementById('draft-drop-zone');
        const selectWrestler = (w) => {
          selected = w;
          draftPendingSelection = w ? { key: focusDiv + ':' + (d.current_pick || 0), name: w } : null;
          if (label) label.textContent = w;
          if (submit) submit.disabled = !w;
          pickArea.querySelectorAll('.draft-pick-btn').forEach(el => {
            el.classList.toggle('border-aew-gold', el.dataset.name === w);
            el.classList.toggle('bg-aew-gold/10', el.dataset.name === w);
          });
        };
        const pickKey = focusDiv + ':' + (d.current_pick || 0);
        const commitPick = () => {
          if (!selected) return;
          if (!confirm('Submit pick: ' + selected + '?')) return;
          makeDraftPick(focusDiv, selected, false, d.current_pick || 0);
        };
        pickArea.querySelectorAll('.draft-pick-btn').forEach(btn => {
          btn.addEventListener('click', () => selectWrestler(btn.dataset.name));
          btn.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', btn.dataset.name);
          });
        });
        if (zone) {
          zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('border-white'); });
          zone.addEventListener('dragleave', () => zone.classList.remove('border-white'));
          zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.classList.remove('border-white');
            const w = e.dataTransfer.getData('text/plain');
            if (w) selectWrestler(w);
          });
        }
        submit?.addEventListener('click', commitPick);
        const filter = document.getElementById('draft-pool-filter');
        filter?.addEventListener('input', () => {
          const q = (filter.value || '').toLowerCase();
          pickArea.querySelectorAll('.draft-pick-btn').forEach(el => {
            const n = (el.dataset.name || '').toLowerCase();
            el.style.display = !q || n.includes(q) ? '' : 'none';
          });
        });
        wireDraftPoolSortToggle(pickArea, () => renderDraft());
        if (draftPendingSelection && draftPendingSelection.key === pickKey && available.includes(draftPendingSelection.name)) {
          selectWrestler(draftPendingSelection.name);
        }
      }
    } else if (d?.status === 'complete') {
      pickArea.innerHTML = '<div class="text-center text-emerald-400 py-4 font-semibold">Draft complete</div>';
    } else {
      // The WHOLE pool (every wrestler, 0-point ones included), spelled exactly as
      // stored, so owners can copy names from here into their autopick list.
      const pool = sortDraftPool((data.masterRoster || []).filter(w => !takenNow.has(w.toLowerCase().trim())));
      const preScroll = document.getElementById('draft-pre-pool')?.scrollTop || 0;
      const orderReady = d?.order_pins?.length;
      const when = d?.scheduled_at ? new Date(d.scheduled_at) : null;
      pickArea.innerHTML = `
        <div class="text-center mb-4">
          <div class="text-lg font-bold">${divisionLabel(focusDiv)} — draft not started</div>
          <div class="text-sm text-amber-400 mt-2">Picks unlock after the commissioner hits <strong>Start Draft</strong>. Then tap a wrestler and Submit Pick.</div>
          ${when && !isNaN(when) ? `<div class="text-sm text-blue-300 mt-1">Starts ${when.toLocaleString()}</div>` : '<div class="text-sm text-gray-500 mt-1">Waiting for commissioner to schedule this draft</div>'}
          ${orderReady
            ? `<div class="text-xs text-gray-400 mt-2">Order locked: ${(d.order_pins || []).map(p => data.users[p]?.name || p).join(' → ')}</div>`
            : `<div class="text-xs text-gray-500 mt-2">Draft order is set when the commissioner runs the Draft Fight and locks the result.</div>`}
        </div>
        <div id="draft-pool-count" class="text-xs text-gray-400 mb-2">Draft pool \u2014 ${pool.length} wrestler${pool.length === 1 ? '' : 's'}</div>
        ${draftPoolSortToggleHtml()}
        ${canTargetNow() ? '<div class="text-xs text-gray-500 mb-2">Won\u2019t be at the draft? Tap <strong class="text-red-400">Target</strong> to add a wrestler to Your Target List (saved automatically).</div>' : ''}
        <div id="draft-pre-pool" class="max-h-96 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
          ${pool.map(w => draftPoolTileHtml(w, { cls: 'draft-pre-card' })).join('') || '<p class="text-gray-500 text-sm">No pool uploaded yet</p>'}
        </div>
      `;
      const prePool = document.getElementById('draft-pre-pool');
      if (prePool) prePool.scrollTop = preScroll; // keep the reader's place when the tab refreshes
      wireTargetButtons(pickArea);
      wireDraftPoolSortToggle(pickArea, () => renderDraft());
    }
  }

  // Board
  if (boardEl) {
    const picks = focus.picks || [];
    if (!picks.length) {
      boardEl.innerHTML = '<p class="text-gray-500">No picks yet</p>';
    } else {
      boardEl.innerHTML = picks.map(p => `
        <div class="flex gap-3 items-center bg-black/40 rounded-lg px-3 py-2">
          <span class="text-gray-500 w-8">#${p.pick_number}</span>
          <span class="text-gray-400 w-12">R${p.round}</span>
          <span class="font-medium w-20 truncate">${data.users[p.pin]?.name || p.pin}</span>
          ${p.wrestler ? portraitHtml(p.wrestler, 'h-12 w-12') : ''}
          <span class="${p.is_auto ? 'text-gray-400 italic' : 'text-white'} truncate"${p.is_auto ? ' title="Autopicked by the system: owner not in the draft room"' : ''}>${p.wrestler || '—'}${p.is_auto ? ' (autopick)' : ''}</span>
        </div>
      `).join('');
    }
  }

  try { await renderDraftFightPanel(focusDiv, canSeeAllDrafts); } catch (e) { console.warn('draft fight', e); }

  // Load user's autopick into textarea
  const ta = document.getElementById('autopick-list');
  if (ta && currentUser) {
    const ranked = await loadAutopick(currentUser);
    if (!ta.value) ta.value = ranked.join('\n');
    refreshTargetButtons();
  }
  await renderAllAutopicks();
}



async function setDraftSchedule() {
  if (guardReadOnly('schedule the draft')) return;
  const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
  const date = document.getElementById('draft-schedule-date')?.value;
  const time = document.getElementById('draft-schedule-time')?.value;
  if (!date || !time) return alert('Pick a date and time');
  const when = new Date(`${date}T${time}`);
  if (isNaN(when.getTime())) return alert('Invalid date/time');

  // Leftover state from a previous draft (complete, picks made, or an old locked
  // order) would block the new one: no fresh order, no banner, "Draft complete".
  const { draft: existing, picks: oldPicks } = await loadDraftState(div);
  const st = existing?.status || 'idle';
  if (st === 'active' || st === 'paused') {
    return alert(`${div.toUpperCase()} draft is ${st}. Finish it before scheduling a new one.`);
  }
  // A locked order on a not-started draft is this season's Draft Fight result: keep it.
  const hasOrder = !!(existing?.order_locked || (existing?.order_pins || []).length);
  const stale = !!existing && (st === 'complete' || (existing.current_pick || 0) > 0 || oldPicks.length > 0);

  if (stale) {
    if (oldPicks.length && !confirm(
      `Reset ${div.toUpperCase()} draft for the new date?\n\n` +
      `This deletes the previous draft's ${oldPicks.length} picks and clears its order. ` +
      `Run a new Draft Fight to set the order. Team rosters are NOT changed.`
    )) return;
    // Only reset if it is still not running (another commissioner tab could have started it)
    const { data: reset, error } = await window.supabaseClient.from('drafts').update({
      status: 'idle',
      order_pins: [],
      order_locked: false,
      current_pick: 0,
      started_at: null,
      scheduled_at: when.toISOString(),
      updated_at: new Date().toISOString()
    }).eq('division', div).or('status.is.null,status.in.(idle,complete)').select('division');
    if (error) return alert('Could not reset draft: ' + error.message);
    if (!reset || !reset.length) return alert(`${div.toUpperCase()} draft changed state (started?). Nothing was reset — refresh and try again.`);
    const { error: delErr } = await window.supabaseClient.from('draft_picks').delete().eq('division', div);
    if (delErr) alert('Draft reset, but old picks could not be deleted: ' + delErr.message + '\n(Start Draft also clears them.)');
  } else {
    await window.supabaseClient.from('drafts').upsert({
      division: div,
      scheduled_at: when.toISOString(),
      updated_at: new Date().toISOString()
    });
  }
  const keptOrder = !stale && hasOrder;
  alert(`${div.toUpperCase()} draft scheduled for ${when.toLocaleString()}` +
    (stale ? '\nPrevious draft cleared. Run a new Draft Fight to set and lock the order.' : '') +
    (keptOrder ? '\nDraft order (from the Draft Fight) is already locked and stays the same.' : ''));
  updateDraftScheduleBanner();
  renderDraft();
}

async function updateDraftScheduleBanner() {
  const banner = document.getElementById('draft-schedule-banner');
  const text = document.getElementById('draft-schedule-text');
  if (!banner || !text) return;

  const { data: rows } = await window.supabaseClient.from('drafts').select('division, scheduled_at, status').not('scheduled_at', 'is', null);
  const upcoming = (rows || []).filter(r => r.scheduled_at && r.status !== 'complete');
  if (!upcoming.length) {
    banner.classList.add('hidden');
    return;
  }

  const parts = upcoming.map(r => {
    const when = new Date(r.scheduled_at);
    return `${r.division.toUpperCase()}: ${when.toLocaleString()}`;
  });
  text.textContent = parts.join('  •  ');
  banner.classList.remove('hidden');
}



async function loadWrestlerPoints() {
  try {
    // Try with prior_points; fall back if column missing
    let rows = null, error = null;
    // Oldest first so, if two rows ever share a name (different capitals), the newest wins.
    let res = await window.supabaseClient.from('wrestler_points').select('name, points, prior_points, updated_at').order('updated_at', { ascending: true, nullsFirst: true });
    if (res.error && String(res.error.message || '').toLowerCase().includes('prior_points')) {
      res = await window.supabaseClient.from('wrestler_points').select('name, points, updated_at').order('updated_at', { ascending: true, nullsFirst: true });
    }
    rows = res.data; error = res.error;
    if (error) {
      console.error('Wrestler points load error (keeping previous values):', error);
      if (!data.wrestlerPoints) data.wrestlerPoints = {};
      if (!data.priorPoints) data.priorPoints = {};
      return;
    }
    const next = {};
    const prior = {};
    data.wrestlerPointNames = {};
    (rows || []).forEach(r => {
      if (!r || !r.name) return;
      const k = String(r.name).toLowerCase().trim();
      next[k] = Number(r.points) || 0;
      (data.wrestlerPointNames = data.wrestlerPointNames || {})[k] = String(r.name).trim();
      // null / missing = no prior-season number recorded for this wrestler
      prior[k] = (r.prior_points === null || r.prior_points === undefined || r.prior_points === '') ? null : (Number(r.prior_points) || 0);
    });
    data.wrestlerPoints = next;
    data.priorPoints = prior;
    console.log('Wrestler points loaded:', Object.keys(data.wrestlerPoints).length, 'prior:', Object.keys(data.priorPoints).filter(k => data.priorPoints[k]).length);
  } catch (e) {
    console.error('Wrestler points load exception (keeping previous values):', e);
    if (!data.wrestlerPoints) data.wrestlerPoints = {};
    if (!data.priorPoints) data.priorPoints = {};
  }
}

/** True once the league has real prior-season numbers (any wrestler with a non-zero
 *  prior). Before that, an all-zero / empty prior column means "never recorded". */
function priorPointsPopulated() {
  return Object.values(data.priorPoints || {}).some(v => v !== null && v !== undefined && Number(v) !== 0);
}

/** Prior-season points, or null when none are recorded for this wrestler.
 *  Rule (same in make_draft_pick): a stored number counts — including a real 0 —
 *  once the league has prior-season numbers at all. Null/missing, or an all-zero
 *  column that was never filled in, means "not recorded". */
function getPriorPts(name) {
  if (!data.priorPoints) return null;
  const v = data.priorPoints[String(name).toLowerCase().trim()];
  if (v === null || v === undefined) return null;
  if (Number(v) === 0 && !priorPointsPopulated()) return null;
  return Number(v) || 0;
}

/** Points shown / ranked in the Draft room: prior season when recorded, else current season total */
function getDraftPts(name) {
  const p = getPriorPts(name);
  if (p !== null) return p;
  return getWrestlerPts(name);
}

// ----- Draft pool sort (each owner's choice, remembered on this device) -----
const DRAFT_POOL_SORT_KEY = 'aew_draft_pool_sort';
function getDraftPoolSort() {
  try { return localStorage.getItem(DRAFT_POOL_SORT_KEY) === 'az' ? 'az' : 'points'; } catch (e) { return 'points'; }
}
function setDraftPoolSort(v) {
  try { localStorage.setItem(DRAFT_POOL_SORT_KEY, v === 'az' ? 'az' : 'points'); } catch (e) {}
}
function sortDraftPool(list, mode = getDraftPoolSort()) {
  const byName = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
  return list.slice().sort(mode === 'az' ? byName : ((a, b) => getDraftPts(b) - getDraftPts(a) || byName(a, b)));
}
function draftPoolSortToggleHtml() {
  const mode = getDraftPoolSort();
  const btn = (v, label) => `<button type="button" data-draft-sort="${v}" class="px-2.5 py-1 rounded ${mode === v ? 'bg-aew-gold text-black font-bold' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}">${label}</button>`;
  return `<div class="flex items-center gap-1 text-xs mb-2"><span class="text-gray-400 mr-1">Sort:</span>${btn('points', 'Prior-season points (high \u2192 low)')}${btn('az', 'A\u2013Z')}</div>`;
}
function wireDraftPoolSortToggle(root, onChange) {
  (root || document).querySelectorAll('[data-draft-sort]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.draftSort === getDraftPoolSort()) return;
    setDraftPoolSort(b.dataset.draftSort);
    onChange();
  }));
}
let draftPendingSelection = null; // keeps the tapped wrestler when the pool is re-sorted

async function savePriorPointsBulk(updates) {
  if (guardReadOnly('update points')) return { ok: false, error: 'View only', saved: 0 };
  // updates = [{name, prior_points}]
  const rows = [];
  const seen = new Map();
  for (const u of updates) {
    const name = (u.name || '').trim();
    if (!name) continue;
    const pts = parseInt(u.prior_points, 10);
    if (isNaN(pts)) continue;
    seen.set(name.toLowerCase(), { name, prior_points: pts, updated_at: new Date().toISOString() });
  }
  for (const row of seen.values()) rows.push(row);
  if (!rows.length) return { ok: false, error: 'No valid lines', saved: 0 };

  // Match existing name casing; keep current season points intact
  try {
    const { data: existing } = await window.supabaseClient.from('wrestler_points').select('name, points');
    const byLower = {};
    (existing || []).forEach(r => { byLower[r.name.toLowerCase().trim()] = r; });
    rows.forEach(r => {
      const ex = byLower[r.name.toLowerCase()];
      if (ex) {
        r.name = ex.name;
        r.points = ex.points; // preserve live season points on upsert
      } else {
        r.points = 0;
      }
    });
  } catch (e) {}

  const { error } = await window.supabaseClient.from('wrestler_points').upsert(rows, { onConflict: 'name' });
  if (error) {
    // Column may not exist yet
    return { ok: false, error: error.message, saved: 0 };
  }
  rows.forEach(r => {
    data.priorPoints = data.priorPoints || {};
    data.priorPoints[r.name.toLowerCase().trim()] = Number(r.prior_points) || 0;
  });
  return { ok: true, saved: rows.length };
}

function getWrestlerPts(name) {
  if (!data.wrestlerPoints) return 0;
  return data.wrestlerPoints[name.toLowerCase().trim()] ?? 0;
}

// ----- Wrestler name matching: case / spacing / apostrophes / known aliases -----
// Aliases live in settings.wrestler_aliases as JSON { "alternate spelling": "Canonical Name" }.
function normWrestlerName(n) {
  return String(n || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'").replace(/[.]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
async function loadWrestlerAliases() {
  try {
    const { data: row } = await window.supabaseClient.from('settings').select('value').eq('key', 'wrestler_aliases').maybeSingle();
    const raw = row && row.value ? JSON.parse(row.value) : {};
    const map = {};
    Object.entries(raw || {}).forEach(([a, c]) => { if (a && c) map[normWrestlerName(a)] = String(c); });
    data.wrestlerAliases = map;
  } catch (e) {
    console.warn('wrestler aliases load', e);
    if (!data.wrestlerAliases) data.wrestlerAliases = {};
  }
  return data.wrestlerAliases;
}
async function saveWrestlerAliases(pairs) { // pairs = [{alias, canonical}]
  if (!pairs.length) return { ok: true };
  const { data: row, error: rErr } = await window.supabaseClient.from('settings').select('value').eq('key', 'wrestler_aliases').maybeSingle();
  if (rErr) return { ok: false, error: rErr.message };
  let raw = {};
  try { raw = row && row.value ? JSON.parse(row.value) : {}; } catch (e) { raw = {}; }
  pairs.forEach(p => { raw[String(p.alias).trim()] = p.canonical; });
  const { error } = await window.supabaseClient.from('settings').upsert({ key: 'wrestler_aliases', value: JSON.stringify(raw) });
  if (error) return { ok: false, error: error.message };
  await loadWrestlerAliases();
  return { ok: true };
}
/** Every wrestler name the league already knows (points table, master list, rosters). norm -> display name */
function knownWrestlerNames() {
  const out = new Map();
  const add = (n) => { const k = normWrestlerName(n); if (k && !out.has(k)) out.set(k, String(n).trim()); };
  Object.values(data.users || {}).forEach(u => (u && u.roster || []).forEach(add)); // roster spelling wins
  (data.masterRoster || []).forEach(add);
  Object.keys(data.wrestlerPointNames || {}).forEach(k => add(data.wrestlerPointNames[k]));
  return out;
}
/** Canonical name for what was typed, or null if no wrestler matches. */
function resolveWrestlerName(typed) {
  const known = knownWrestlerNames();
  const k = normWrestlerName(typed);
  if (known.has(k)) return known.get(k);
  const alias = (data.wrestlerAliases || {})[k];
  if (alias) return known.get(normWrestlerName(alias)) || alias;
  return null;
}
function wrestlerNameSuggestions(typed, limit = 5) {
  const t = normWrestlerName(typed).replace(/[^a-z0-9 ]/g, '');
  const tw = t.split(' ').filter(Boolean);
  const bigrams = (x) => { const s = new Set(); for (let i = 0; i < x.length - 1; i++) s.add(x.slice(i, i + 2)); return s; };
  const tb = bigrams(t.replace(/ /g, ''));
  const scored = [...knownWrestlerNames().entries()].map(([k, name]) => {
    const c = k.replace(/[^a-z0-9 ]/g, ''); const cb = bigrams(c.replace(/ /g, ''));
    let inter = 0; tb.forEach(b => { if (cb.has(b)) inter++; });
    let score = (2 * inter) / ((tb.size + cb.size) || 1);
    const cw = c.split(' ');
    if (tw.some(w => w.length > 2 && cw.includes(w))) score += 0.35;
    if (c.startsWith(t) || t.startsWith(c)) score += 0.2;
    return { name, score };
  }).filter(x => x.score > 0.3).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(x => x.name);
}
/**
 * Maps typed names to wrestlers. If any are unknown, shows Devin a chooser inside `host`
 * and resolves only when every name has an answer. Resolves to { map: {typed: canonical}, cancelled }.
 * Nothing is saved by this function except optional remembered aliases.
 */
function resolveWrestlerNamesInteractive(typedNames, host) {
  return new Promise((resolve) => {
    const map = {}; const unknown = [];
    [...new Set(typedNames.map(n => String(n).trim()).filter(Boolean))].forEach(n => {
      const c = resolveWrestlerName(n);
      if (c) map[n] = c; else unknown.push(n);
    });
    if (!unknown.length) return resolve({ map, cancelled: false });
    if (!host) { alert('Unknown wrestler names: ' + unknown.join(', ')); return resolve({ map, cancelled: true }); }
    const esc = (x) => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const all = [...knownWrestlerNames().values()].sort((a, b) => a.localeCompare(b));
    const rows = unknown.map((n, i) => {
      const sug = wrestlerNameSuggestions(n);
      const opts = '<option value="">\u2014 choose \u2014</option>' +
        (sug.length ? '<optgroup label="Likely matches">' + sug.map(s => `<option value="w:${esc(s)}">${esc(s)}</option>`).join('') + '</optgroup>' : '') +
        `<option value="new">\u2795 Add as new wrestler: ${esc(n)}</option>` +
        '<optgroup label="All wrestlers">' + all.map(s => `<option value="w:${esc(s)}">${esc(s)}</option>`).join('') + '</optgroup>';
      return `<div class="flex flex-wrap items-center gap-2 py-1 border-b border-gray-800" data-unk="${i}">
        <span class="font-bold text-white min-w-[10rem]">${esc(n)}</span>
        <select class="wn-pick bg-black border border-gray-700 rounded px-2 py-1 text-sm">${opts}</select>
        <label class="text-xs text-gray-300 flex items-center gap-1"><input type="checkbox" class="wn-remember" checked> remember this spelling</label></div>`;
    }).join('');
    host.className = 'text-sm text-yellow-300';
    host.innerHTML = `<div class="font-bold mb-1">Nothing saved yet. These names don't match a wrestler \u2014 pick who each one is:</div>${rows}
      <div class="mt-2 flex gap-2"><button type="button" class="wn-go bg-aew-gold text-black font-bold px-3 py-1 rounded" disabled>Continue and save</button>
      <button type="button" class="wn-cancel bg-gray-700 px-3 py-1 rounded">Cancel</button></div>`;
    const go = host.querySelector('.wn-go');
    const picks = [...host.querySelectorAll('.wn-pick')];
    const check = () => { go.disabled = picks.some(p => !p.value); };
    picks.forEach(p => p.addEventListener('change', check));
    host.querySelector('.wn-cancel').addEventListener('click', () => { host.textContent = 'Cancelled. Nothing was saved.'; host.className = 'text-sm text-gray-400'; resolve({ map, cancelled: true }); });
    go.addEventListener('click', async () => {
      if (picks.some(p => !p.value)) return;
      const remember = [];
      host.querySelectorAll('[data-unk]').forEach(div => {
        const n = unknown[Number(div.dataset.unk)];
        const v = div.querySelector('.wn-pick').value;
        if (v === 'new') { map[n] = n; return; }
        const canonical = v.slice(2);
        map[n] = canonical;
        if (div.querySelector('.wn-remember').checked && normWrestlerName(n) !== normWrestlerName(canonical)) remember.push({ alias: n, canonical });
      });
      if (remember.length) {
        const r = await saveWrestlerAliases(remember);
        if (!r.ok) console.warn('Could not remember aliases', r.error);
      }
      resolve({ map, cancelled: false });
    });
  });
}

async function saveWrestlerPointsBulk(updates) {
  // updates = [{name, points}, ...]. One bulk upsert, then re-read and compare every row.
  // Returns { ok, saved, total, failed: [{name, points, reason}], error }
  if (guardReadOnly('update points')) return { ok: false, error: 'View only', saved: 0, total: 0, failed: [] };
  const sb = window.supabaseClient;
  const failed = [];
  const seen = new Map(); // lowercase -> row (last line wins)
  for (const u of updates) {
    const name = String(u.name || '').trim();
    const pts = parseInt(u.points, 10);
    if (!name || isNaN(pts)) { failed.push({ name: name || String(u.raw || '(blank)'), points: u.points, reason: 'could not read this line' }); continue; }
    seen.set(name.toLowerCase(), { name, points: pts });
  }
  const want = [...seen.values()];
  if (!want.length) return { ok: false, error: 'No valid updates', saved: 0, total: failed.length, failed };

  // Match the name already in the database (any capitals) so we update that row instead of making a twin.
  const { data: existing, error: rErr } = await sb.from('wrestler_points').select('name, updated_at').order('updated_at', { ascending: true, nullsFirst: true });
  if (rErr) return { ok: false, error: 'Could not read current points: ' + rErr.message, saved: 0, total: want.length + failed.length, failed: failed.concat(want.map(w => ({ ...w, reason: 'not saved' }))) };
  const canon = {};
  (existing || []).forEach(r => { canon[String(r.name).toLowerCase().trim()] = r.name; });
  const now = new Date().toISOString();
  const rows = want.map(w => ({ name: canon[w.name.toLowerCase()] || w.name, points: w.points, updated_at: now }));

  const { error } = await sb.from('wrestler_points').upsert(rows, { onConflict: 'name' });
  if (error) console.error('Bulk wrestler points error:', error);

  // Verify: re-read and compare every row we meant to save.
  const { data: after, error: vErr } = await sb.from('wrestler_points').select('name, points');
  const got = {};
  (after || []).forEach(r => { got[String(r.name).toLowerCase().trim()] = Number(r.points); });
  let saved = 0;
  for (const r of rows) {
    const k = r.name.toLowerCase().trim();
    if (!vErr && got[k] === r.points) {
      if (data.wrestlerPoints) data.wrestlerPoints[k] = r.points;
      saved++;
    } else {
      failed.push({ name: r.name, points: r.points, reason: vErr ? 'could not double-check' : (error ? error.message : 'did not stick') });
    }
  }
  return { ok: failed.length === 0, saved, total: rows.length + failed.filter(f => f.reason === 'could not read this line').length, failed, error: failed.map(f => f.name + ' (' + f.reason + ')').join('; ') };
}

/** Shows the save result in the score message box, with a Retry button for any failed names. */
function showWrestlerSaveResult(msg, result, onRetry) {
  if (!msg) return;
  if (result.ok) {
    msg.textContent = 'Saved and double-checked ' + result.saved + ' wrestler' + (result.saved === 1 ? '' : 's') + '.';
    msg.className = 'text-sm text-emerald-400';
    return;
  }
  const esc = (x) => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const list = (result.failed || []).map(f => '<li>' + esc(f.name) + (f.points !== undefined && !isNaN(parseInt(f.points, 10)) ? ' ' + esc(f.points) : '') + ' \u2014 ' + esc(f.reason) + '</li>').join('');
  msg.className = 'text-sm text-red-400';
  msg.innerHTML = '<div class="font-bold">Saved ' + (result.saved || 0) + '. These did NOT save:</div><ul class="list-disc ml-5">' + list + '</ul>' +
    (result.error && !(result.failed || []).length ? '<div>' + esc(result.error) + '</div>' : '') +
    '<button type="button" id="wp-retry-btn" class="mt-2 bg-aew-gold text-black font-bold px-3 py-1 rounded">Retry these</button>';
  const retryable = (result.failed || []).filter(f => f.reason !== 'could not read this line');
  const btn = document.getElementById('wp-retry-btn');
  if (btn) {
    if (!retryable.length) btn.remove();
    else btn.addEventListener('click', () => onRetry(retryable.map(f => ({ name: f.name, points: f.points }))));
  }
}



async function renderAllAutopicks() {
  const el = document.getElementById('draft-autopick-viewer');
  if (!el) return;
  if (!data.users[currentUser]?.isCommissioner) {
    el.innerHTML = '';
    return;
  }
  const { data: rows } = await window.supabaseClient.from('draft_autopicks').select('pin, ranked, updated_at');
  if (!rows || !rows.length) {
    el.innerHTML = '<p class="text-gray-500">No target lists submitted yet</p>';
    return;
  }
  el.innerHTML = rows.map(r => {
    const name = data.users[r.pin]?.name || r.pin;
    const list = (r.ranked || []).join(', ') || '(empty)';
    const when = r.updated_at ? new Date(r.updated_at).toLocaleString() : '';
    return `<div class="bg-black/40 rounded-lg px-3 py-2">
      <div class="font-medium">${name} <span class="text-xs text-gray-500">${when}</span></div>
      <div class="text-xs text-gray-400 mt-1">${list}</div>
    </div>`;
  }).join('');
}



// ---------- RED ALERT Broadcasts ----------
let pendingBroadcasts = [];
let currentAlertId = null;

async function loadPendingBroadcasts() {
  if (!currentUser) return;
  try {
    // Get all broadcasts targeted at this user or 'all'
    const { data: broadcasts } = await window.supabaseClient
      .from('broadcasts')
      .select('*')
      .or(`target.eq.all,target.eq.${currentUser}`)
      .order('created_at', { ascending: true });

    if (!broadcasts || !broadcasts.length) {
      pendingBroadcasts = [];
      return;
    }

    // Get acks for this user
    const { data: acks } = await window.supabaseClient
      .from('broadcast_acks')
      .select('broadcast_id')
      .eq('pin', currentUser);

    const ackedIds = new Set((acks || []).map(a => a.broadcast_id));
    pendingBroadcasts = broadcasts.filter(b => !ackedIds.has(b.id));
    showNextAlert();
  } catch (e) {
    console.error('Broadcast load error:', e);
  }
}

function showNextAlert() {
  const modal = document.getElementById('red-alert-modal');
  const msgEl = document.getElementById('red-alert-message');
  if (!modal || !msgEl) return;

  if (!pendingBroadcasts.length) {
    modal.classList.add('hidden');
    currentAlertId = null;
    return;
  }

  const alert = pendingBroadcasts[0];
  currentAlertId = alert.id;
  const copyBtn = document.getElementById('red-alert-copy');
  if (isWaiverAlert(alert.message)) {
    const full = WAIVER_ALERT_HEADER + '\n\n' + normalizeWaiverReportText(alert.message);
    msgEl.textContent = full;
    msgEl.scrollTop = 0;
    if (copyBtn) { copyBtn.classList.remove('hidden'); copyBtn.onclick = () => copyWithFeedback(copyBtn, full); }
  } else {
    msgEl.textContent = alert.message;
    msgEl.scrollTop = 0;
    if (copyBtn) { copyBtn.classList.add('hidden'); copyBtn.onclick = null; }
  }
  modal.classList.remove('hidden');
}

async function ackCurrentAlert() {
  if (!currentAlertId || !currentUser) return;
  const cur = (pendingBroadcasts || []).find(b => b.id === currentAlertId);
  const bulk = /SHOW RESULTS|SCRAPE|WAIVER WIRE AUTO-RUN/i.test(String(cur && cur.message || ''));
  const ids = bulk
    ? (pendingBroadcasts || []).filter(b => /SHOW RESULTS|SCRAPE|WAIVER WIRE AUTO-RUN/i.test(String(b.message || ''))).map(b => b.id)
    : [currentAlertId];
  const { error } = await window.supabaseClient.rpc('ack_broadcasts', {
    p_token: getSessionToken() || '',
    p_broadcast_ids: ids
  });
  if (error) console.warn('ack_broadcasts', error);
  pendingBroadcasts = pendingBroadcasts.filter(b => !ids.includes(b.id));
  currentAlertId = null;
  showNextAlert();
}

async function sendBroadcast() {
  const target = document.getElementById('broadcast-target')?.value || 'all';
  const message = (document.getElementById('broadcast-message')?.value || '').trim();
  const status = document.getElementById('broadcast-status');
  if (!message) {
    if (status) { status.textContent = 'Enter a message'; status.className = 'text-sm mt-3 text-red-400'; }
    return;
  }

  const { error } = await window.supabaseClient.rpc('commish_send_broadcast', {
    p_token: getSessionToken() || '',
    p_target: target,
    p_message: message
  });

  if (error) {
    if (status) { status.textContent = 'Error: ' + error.message; status.className = 'text-sm mt-3 text-red-400'; }
    return;
  }

  document.getElementById('broadcast-message').value = '';
  if (status) { status.textContent = 'RED ALERT sent!'; status.className = 'text-sm mt-3 text-emerald-400'; }
  renderBroadcastHistory();
}

async function renderBroadcastHistory() {
  const el = document.getElementById('broadcast-history');
  if (!el) return;
  const { data: rows } = await window.supabaseClient
    .from('broadcasts')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(20);
  if (!rows || !rows.length) {
    el.innerHTML = '<p>None yet</p>';
    return;
  }
  el.innerHTML = rows.map(b => {
    const targetName = b.target === 'all' ? 'Everyone' : (data.users[b.target]?.name || b.target);
    const when = new Date(b.created_at).toLocaleString();
    return `<div class="bg-black/40 rounded-lg px-3 py-2 border border-gray-800">
      <div class="flex justify-between gap-2 text-xs text-gray-500 mb-1">
        <span>To: <span class="text-gray-300">${targetName}</span></span>
        <span>${when}</span>
      </div>
      <div class="text-gray-200">${b.message}</div>
    </div>`;
  }).join('');
}

function renderBroadcastTab() {
  // Populate target select
  const sel = document.getElementById('broadcast-target');
  if (sel) {
    const players = Object.entries(data.users)
      .filter(([_, u]) => u.division)
      .map(([pin, u]) => ({ pin, name: u.name, division: u.division }));
    sel.innerHTML = '<option value="all">Everyone</option>' +
      players.map(p => `<option value="${p.pin}">${p.name} (${p.division})</option>`).join('');
  }
  renderBroadcastHistory();
}



async function softRefreshAfterImportHook() {
  try {
    /* scrape auto-invoke disabled — cron + login were stacking RED ALERTs */
  } catch (e) { console.warn(e); }
}
async function softRefresh(showToast = false) {
  if (!currentUser) return;
  try {
    await loadAllData();
    if (isReadOnlyViewer()) setTimeout(() => applyReadOnlyMode(), 0);
  if (purgeCheckInterval) clearInterval(purgeCheckInterval);
  purgeCheckInterval = setInterval(() => {
    checkAndRunScheduledPurge().catch(() => {});
  }, 60000);
    // Re-render the current visible tab
    const active = document.querySelector('.nav-btn.active');
    const tab = active?.dataset?.tab || 'standings';
    if (tab === 'standings') renderStandings();
    else if (tab === 'calendar') renderCalendar();
    else if (tab === 'myteam') renderMyTeam();
    else if (tab === 'transactions') { renderWaiver(); }
    else if (tab === 'draft') renderDraft();
    else if (tab === 'broadcast') renderBroadcastTab();
    else if (tab === 'commissioner') renderCommissioner();
    else if (tab === 'rules') renderScoringTable();

    await loadPendingBroadcasts(); pollWheelLive();
    await updateDraftScheduleBanner();
    updateTradeBanner();

    if (showToast) {
      const badge = document.getElementById('user-badge');
      if (badge) {
        const old = badge.textContent;
        badge.textContent = 'Updated ✓';
        setTimeout(() => { badge.textContent = old; }, 1500);
      }
    }
  } catch (e) {
    console.error('softRefresh error:', e);
  }
}

// Auto-refresh every 30 seconds while logged in
setInterval(() => {
  if (currentUser && !document.hidden) softRefresh(false);
}, 30000);

// Refresh when tab becomes visible again
document.addEventListener('visibilitychange', () => {
  // Back from the background: our presence data is stale, restart the absent watch
  draftPresenceResetPending = true;
  if (!document.hidden && currentUser) softRefresh(false);
});
// Tab restored from back/forward cache, or resumed after the browser froze it
window.addEventListener('pageshow', () => { draftPresenceResetPending = true; });
document.addEventListener('resume', () => { draftPresenceResetPending = true; });



// ---------- Team Score Entry (Commissioner) ----------
function renderScoreInputs() {
  const el = document.getElementById('score-inputs');
  if (!el) return;

  const divs = getLeagueDivisions();
  const byDiv = {};
  divs.forEach(d => { byDiv[d] = []; });
  Object.entries(data.users)
    .filter(([_, u]) => u.division)
    .sort((a, b) => a[1].name.localeCompare(b[1].name))
    .forEach(([pin, u]) => { if (byDiv[u.division]) byDiv[u.division].push([pin, u]); });

  const row = ([pin, u]) => {
    const cur = data.points[pin] || 0;
    return `
    <div class="flex items-center gap-2 flex-wrap py-1">
      <span class="text-sm w-28 font-medium" title="Owner: ${teamOwnerLabel(pin)}">${teamDisplayName(pin)}</span>
      <span class="text-xs text-gray-500">Now: <span class="text-white font-mono">${cur}</span></span>
      <input type="number" data-pin="${pin}" data-current="${cur}" class="score-add-input w-28 bg-black border border-gray-700 rounded-lg px-2 py-1.5 text-sm" placeholder="New total" />
    </div>`;
  };

  el.innerHTML = `
    <p class="text-xs text-gray-400 mb-3 md:col-span-2">Enter <strong>new season totals</strong> for every team that scored (every division), then click <strong>Save Scores</strong> once. Blank = unchanged. Do not save one division at a time.</p>
    <div class="grid md:grid-cols-2 gap-6">
      ${divs.map(d => `<div>
        <h4 class="text-sm font-bold ${divisionColor(d)} mb-2">${divs.length === 1 ? 'All teams' : divisionLabel(d)}</h4>
        ${byDiv[d].map(row).join('') || '<p class="text-gray-500 text-sm">No teams</p>'}
      </div>`).join('')}
    </div>`;
}

async function saveScores() {
  if (guardReadOnly('update scores')) return;
  const inputs = document.querySelectorAll('.score-add-input');

  // Inputs are NEW TOTALS. Blank = leave that team alone (and leave their last_delta alone).
  // Example: Ford is 203, enter 203 → delta 0 (red 0). Enter 208 → delta +5 (green).
  // CRITICAL: only update teams with a value. Never clear other teams' points or deltas.
  const scored = [];
  for (const input of inputs) {
    const raw = (input.value || '').trim();
    const pin = input.dataset.pin;
    if (!pin || raw === '') continue;
    const newTotal = parseInt(raw, 10);
    if (isNaN(newTotal)) continue;
    if (newTotal < 0) {
      alert('Points cannot be negative for ' + (data.users[pin]?.name || pin));
      return;
    }
    scored.push({ pin, newTotal, name: data.users[pin]?.name || pin });
  }
  if (scored.length === 0) {
    alert('Enter the new total for at least one team.\n\nTip: Fill ' + (getLeagueDivisions().join() === 'east,west' ? 'East AND West' : 'every division') + ', then Save once.');
    return;
  }

  // Reload latest points from DB so deltas are accurate (read-only — does not write)
  try {
    const { data: teams } = await window.supabaseClient.from('teams').select('pin, points, last_delta');
    (teams || []).forEach(t => {
      data.points[t.pin] = t.points || 0;
      if (data.users[t.pin]) data.users[t.pin].lastDelta = t.last_delta;
    });
  } catch (e) {
    console.error('Could not refresh points before save', e);
  }

  // Build preview with deltas
  const lines = scored.map(({ pin, newTotal, name }) => {
    const current = data.points[pin] || 0;
    const delta = newTotal - current;
    const dStr = delta > 0 ? '+' + delta : String(delta);
    return name + ': ' + current + ' → ' + newTotal + ' (' + dStr + ')';
  });
  if (!confirm('Save these totals?\n\n' + lines.join('\n') + '\n\nTeams left blank will not be changed.')) {
    return;
  }

  // Guard: warn if any total drops a lot (likely typo)
  const bigDrop = scored.filter(({ pin, newTotal }) => {
    const current = data.points[pin] || 0;
    return current > 0 && newTotal < current - 20;
  });
  if (bigDrop.length) {
    const names = bigDrop.map(s => s.name + ' (' + (data.points[s.pin]||0) + '→' + s.newTotal + ')').join(', ');
    if (!confirm('WARNING: large score drop for: ' + names + '\n\nContinue anyway?')) return;
  }

  const results = await Promise.all(scored.map(async ({ pin, newTotal }) => {
    const current = data.points[pin] || 0;
    const delta = newTotal - current;
    try {
      await saveTeamPoints(pin, newTotal, delta);
      return { pin, ok: true };
    } catch (e) {
      console.error('save failed', pin, e);
      return { pin, ok: false, error: e.message || String(e) };
    }
  }));

  const failed = results.filter(r => !r.ok);
  const okCount = results.filter(r => r.ok).length;

  // Clear only the inputs we used (not related to DB)
  for (const input of inputs) input.value = '';

  renderScoreInputs();
  populateEditRosterSelect();
  renderFantasyChampSelect();
  renderWaiverReports();
  renderStandings();

  if (failed.length) {
    alert('Saved ' + okCount + ' team(s), but FAILED for: ' + failed.map(f => data.users[f.pin]?.name || f.pin).join(', ') + '\nPoints for failed teams were NOT changed.');
  } else {
    alert('Saved points for ' + okCount + ' team(s) (' + (getLeagueDivisions().join() === 'east,west' ? 'East + West' : 'all divisions') + ' in one save). Standings updated.');
  }
}

// Also allow setting absolute total (optional helper)
async function setAbsoluteTeamPoints(pin, total) {
  await saveTeamPoints(pin, total);
  renderScoreInputs();
  populateEditRosterSelect();
  renderFantasyChampSelect();
  renderWaiverReports();
  const scoreEvent = document.getElementById('score-event');
  if (scoreEvent && scoreEvent.options.length <= 1) {
    const events = ['Dynamite', 'Collision', 'Rampage', 'PPV / Special', 'Foreign Object', 'Other'];
    events.forEach(e => {
      const opt = document.createElement('option');
      opt.value = e;
      opt.textContent = e;
      scoreEvent.appendChild(opt);
    });
  }
  renderStandings();
}




function waiverDeadlinePassed() {
  if (!data.waiverDeadline) return false;
  const d = new Date(data.waiverDeadline);
  if (isNaN(d.getTime())) return false;
  return Date.now() >= d.getTime();
}

function claimsAreSealed() {
  // Sealed = deadline is set AND has not passed yet. Nobody (incl. Devin) sees others' claims.
  if (!data.waiverDeadline) return false; // no deadline → not sealed by time (still private per-user)
  return !waiverDeadlinePassed();
}

function updateWaiverDeadlineBanner() {
  const banner = document.getElementById('waiver-deadline-banner');
  const text = document.getElementById('waiver-deadline-banner-text');
  if (!banner || !text) return;

  if (!data.waiverDeadline) {
    banner.classList.add('hidden');
    text.textContent = '';
    return;
  }

  const deadline = new Date(data.waiverDeadline);
  if (isNaN(deadline.getTime())) {
    banner.classList.add('hidden');
    return;
  }

  const now = new Date();
  const when = deadline.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });

  if (now >= deadline) {
    text.textContent = 'Waiver deadline has passed (' + when + '). Claims are locked / processing.';
  } else {
    text.textContent = 'Waiver claims due by ' + when + '. Submit before this time. Claims are hidden from all players and the commissioner until the deadline.';
  }
  banner.classList.remove('hidden');
}



function populateEditRosterSelect() {
  const sel = document.getElementById('edit-roster-team');
  if (!sel) return;
  const current = sel.value;
  const teams = Object.entries(data.users)
    .filter(([_, u]) => u.division)
    .sort((a, b) => {
      if (a[1].division !== b[1].division) return a[1].division.localeCompare(b[1].division);
      return a[1].name.localeCompare(b[1].name);
    });
  sel.innerHTML = '<option value="">Select team...</option>' +
    teams.map(([pin, u]) => `<option value="${pin}">${u.name} (${u.division}) — ${(u.roster || []).length}/${u.maxRoster || 8}</option>`).join('');
  if (current) sel.value = current;
}

function loadEditRosterText() {
  const pin = document.getElementById('edit-roster-team')?.value;
  const ta = document.getElementById('edit-roster-text');
  const msg = document.getElementById('edit-roster-msg');
  if (!ta) return;
  if (!pin || !data.users[pin]) {
    ta.value = '';
    return;
  }
  ta.value = (data.users[pin].roster || []).join('\n');
  const size = document.getElementById('edit-roster-size');
  if (size) size.value = String(data.users[pin].maxRoster || 8);
  if (msg) msg.textContent = (data.users[pin].name || pin) + ' is allowed ' + (data.users[pin].maxRoster || 8) + ' spots. Set size, then add the name and Save Roster.';
}


async function setRosterSize() {
  const pin = document.getElementById('edit-roster-team')?.value;
  const msg = document.getElementById('edit-roster-msg');
  const max = parseInt(document.getElementById('edit-roster-size')?.value, 10);
  if (!pin || !data.users[pin]) {
    if (msg) { msg.textContent = 'Select a team first'; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  if (!max || max < 1 || max > 12) {
    if (msg) { msg.textContent = 'Roster size must be 1–12'; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  const { error } = await window.supabaseClient.from('teams').update({ max_roster: max }).eq('pin', pin);
  if (error) {
    if (msg) { msg.textContent = 'Could not set size: ' + error.message; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  data.users[pin].maxRoster = max;
  if (msg) { msg.textContent = (data.users[pin].name || pin) + ' can now carry ' + max + '. Add the name below and Save Roster.'; msg.className = 'text-sm mt-2 text-emerald-400'; }
  populateEditRosterSelect();
  renderStandings();
}

async function saveEditRoster() {
  const pin = document.getElementById('edit-roster-team')?.value;
  const ta = document.getElementById('edit-roster-text');
  const msg = document.getElementById('edit-roster-msg');
  if (!pin || !data.users[pin]) {
    if (msg) { msg.textContent = 'Select a team first'; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  const roster = (ta?.value || '').split('\n').map(l => l.trim()).filter(Boolean);
  const sizeEl = document.getElementById('edit-roster-size');
  const max = parseInt(sizeEl?.value, 10) || data.users[pin].maxRoster || 8;
  if (roster.length > max) {
    if (msg) { msg.textContent = 'That is ' + roster.length + ' names. Set roster size to at least ' + roster.length + ' first.'; msg.className = 'text-sm mt-2 text-red-400'; }
    return;
  }
  await saveTeamRoster(pin, roster, max);
  data.users[pin].roster = roster;
  if (msg) {
    msg.textContent = `Saved ${data.users[pin].name}: ${roster.length} wrestlers`;
    msg.className = 'text-sm mt-2 text-emerald-400';
  }
  populateEditRosterSelect();
  renderFantasyChampSelect();
  renderStandings();
}



function getFantasyChampionPin() {
  return data.fantasyChampion || null;
}

function isFantasyChampion(pin) {
  return pin && data.fantasyChampion && pin === data.fantasyChampion;
}

function champCrown(pin) {
  return isFantasyChampion(pin) ? ' 👑' : '';
}

async function loadFantasyChampion() {
  try {
    const { data: row } = await window.supabaseClient
      .from('settings')
      .select('value')
      .eq('key', 'fantasy_champion')
      .maybeSingle();
    data.fantasyChampion = row?.value || null;
  } catch (e) {
    console.error('fantasy champion load', e);
    data.fantasyChampion = null;
  }
}

function renderFantasyChampSelect() {
  const sel = document.getElementById('fantasy-champ-select');
  if (!sel) return;
  const teams = Object.entries(data.users)
    .filter(([_, u]) => u.division)
    .sort((a, b) => a[1].name.localeCompare(b[1].name));
  sel.innerHTML = '<option value="">No champion set</option>' +
    teams.map(([pin, u]) => `<option value="${pin}">${u.name} (${u.division})</option>`).join('');
  if (data.fantasyChampion) sel.value = data.fantasyChampion;
}

async function saveFantasyChampion() {
  const pin = document.getElementById('fantasy-champ-select')?.value || '';
  const msg = document.getElementById('fantasy-champ-msg');
  await window.supabaseClient.from('settings').upsert({
    key: 'fantasy_champion',
    value: pin
  });
  data.fantasyChampion = pin || null;
  if (msg) {
    msg.textContent = pin
      ? `Champion set to ${data.users[pin]?.name || pin}`
      : 'Champion cleared';
    msg.className = 'text-sm mt-2 text-emerald-400';
  }
  renderStandings();
  renderLeagueRosters();
  renderPastChampions();
  try { fillNewSeasonChampionAndName(); } catch (e) {}
}



// ---------------------------------------------------------------------------
// Season name + Past Champions (settings rows 'season_name' and 'past_champions').
// The defaults below are only used while those rows don't exist yet, so the site
// looks the same before and after the seed. Entry format is unchanged:
// { season: <number, sets the order>, name: <champion as shown> } plus an optional
// label for a custom season name (no label = shown as "Season <number>").
// ---------------------------------------------------------------------------
const DEFAULT_SEASON_NAME = 'Season 9';
const DEFAULT_PAST_CHAMPIONS = [
  { season: 1, name: 'Devin' },
  { season: 2, name: 'Gally' },
  { season: 3, name: 'Stess' },
  { season: 4, name: 'Kamill' },
  { season: 5, name: 'Devin' },
  { season: 6, name: 'Evan' },
  { season: 7, name: 'Bito and Boti tag team' },
  { season: 8, name: 'Josh' },
];
const SEASON_NAME_MAX = 40;
const CHAMPION_NAME_MAX = 60;

function escHtml(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function cleanSeasonName(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, SEASON_NAME_MAX);
}
function getSeasonName() {
  return cleanSeasonName(data.seasonName) || DEFAULT_SEASON_NAME;
}
function seasonShortName(name) {
  const m = /^season\s+(\d+)$/i.exec(name || '');
  return m ? 'S' + m[1] : name;
}
function defaultSeasonLabel(n) { return 'Season ' + n; }
function pastChampionLabel(c) { return (c && c.label) || defaultSeasonLabel(c.season); }

// Normalise one entry. Returns null when it is unusable.
function normalizePastChampion(c) {
  if (!c || typeof c !== 'object') return null;
  const season = Number(c.season);
  const name = String(c.name == null ? '' : c.name).replace(/\s+/g, ' ').trim().slice(0, CHAMPION_NAME_MAX);
  if (!Number.isInteger(season) || season < 1 || season > 999 || !name) return null;
  const out = { season, name };
  const label = cleanSeasonName(c.label);
  if (label && label.toLowerCase() !== defaultSeasonLabel(season).toLowerCase()) out.label = label;
  return out;
}
function parsePastChampions(raw) {
  let arr;
  try { arr = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
  if (!Array.isArray(arr)) return null;
  return arr.map(normalizePastChampion).filter(Boolean).sort((a, b) => a.season - b.season);
}
function getPastChampions() {
  return Array.isArray(data.pastChampions) ? data.pastChampions.slice() : DEFAULT_PAST_CHAMPIONS.map(c => ({ ...c }));
}
// The season number for the season that is ending: "Season 9" -> 9, a custom name
// -> one after the highest recorded season.
function outgoingSeasonNumber(name, list) {
  const m = /^season\s+(\d+)$/i.exec(name || '');
  const maxSeason = Math.max(0, ...(list || []).map(c => c.season));
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= 999 && !(list || []).some(c => c.season === n)) return n;
  }
  return maxSeason + 1;
}
// "Season 9" -> "Season 10", "Summer 2026" -> "Summer 2027", no number -> "Season <n+1>".
function suggestNextSeasonName(cur, outgoingNumber) {
  const m = /^(.*?)(\d+)(\D*)$/.exec(cur || '');
  if (m) return cleanSeasonName(m[1] + (parseInt(m[2], 10) + 1) + m[3]);
  return defaultSeasonLabel((outgoingNumber || 0) + 1);
}
// "JOSH" -> "Josh"; mixed-case names are kept as typed.
function championDisplayName(u) {
  const n = String((u && u.name) || '').trim();
  if (n && n === n.toUpperCase() && /[A-Z]/.test(n)) return n.toLowerCase().replace(/(^|[\s\-'])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  return n;
}

function applySeasonNameToPage() {
  const n = getSeasonName();
  if (typeof document === 'undefined') return;
  if (window.__aewTitleBase == null) {
    const t = document.title || '';
    window.__aewTitleBase = t.endsWith(DEFAULT_SEASON_NAME) ? t.slice(0, t.length - DEFAULT_SEASON_NAME.length) : 'AEW Fantasy League \u2013 ';
  }
  document.title = window.__aewTitleBase + n;
  document.querySelectorAll('[data-season-name]').forEach(el => { el.textContent = n; });
  document.querySelectorAll('[data-season-short]').forEach(el => {
    el.textContent = seasonShortName(n);
  });
}

function renderPastChampions() {
  const el = document.getElementById('past-champions-list');
  if (!el) return;
  const list = getPastChampions();
  if (!list.length) {
    el.innerHTML = '<p class="px-4 py-3 text-gray-500 text-sm">No past champions recorded yet.</p>';
    return;
  }

  // Crown on the most recent entry only if that person is also the active fantasy champion
  const currentPin = data.fantasyChampion;
  const currentName = currentPin ? (data.users[currentPin]?.name || '') : '';
  const latestSeason = Math.max(...list.map(x => x.season));

  el.innerHTML = list.slice().reverse().map((c) => {
    const isLatest = c.season === latestSeason;
    const showCrown = isLatest && currentName && currentName.toLowerCase() === c.name.toLowerCase();
    // Also match if champion name is Josh and entry is Josh
    const showCrown2 = isLatest && currentPin && (data.users[currentPin]?.name || '').toLowerCase().includes('josh') && c.name.toLowerCase() === 'josh';
    const crown = (showCrown || showCrown2) ? ' 👑' : '';
    const labelCls = c.label ? 'text-gray-500 text-sm min-w-[4rem]' : 'text-gray-500 text-sm w-16';
    return `
      <div class="flex items-center justify-between px-4 py-3 ${isLatest ? 'bg-aew-gold/5' : ''}">
        <div class="flex items-center gap-3">
          <span class="${labelCls}">${escHtml(pastChampionLabel(c))}</span>
          <span class="font-semibold ${isLatest ? 'text-aew-gold' : ''}">${escHtml(c.name)}${crown}</span>
        </div>
        ${isLatest ? '<span class="text-xs text-aew-gold">Current</span>' : ''}
      </div>
    `;
  }).join('');
}

// ---- Commissioner: season name + past champions editor ----
function fillSeasonNameEditor() {
  const inp = document.getElementById('season-name-input');
  if (inp && !inp.dataset.dirty && document.activeElement !== inp) inp.value = getSeasonName();
}

async function saveSeasonName() {
  if (guardReadOnly('change the season name')) return;
  if (!isCommissioner()) return alert('Only the commissioner can change the season name.');
  const inp = document.getElementById('season-name-input');
  const msg = document.getElementById('season-name-msg');
  const name = cleanSeasonName(inp?.value);
  if (!name) return alert('Enter a season name (for example "' + DEFAULT_SEASON_NAME + '").');
  const { error } = await window.supabaseClient.from('settings').upsert({ key: 'season_name', value: name });
  if (error) { if (msg) { msg.textContent = 'Could not save: ' + error.message; msg.className = 'text-sm mt-2 text-red-400'; } return; }
  data.seasonName = name;
  if (inp) { inp.value = name; delete inp.dataset.dirty; }
  applySeasonNameToPage();
  if (msg) { msg.textContent = 'Season name saved: ' + name; msg.className = 'text-sm mt-2 text-emerald-400'; }
}

function pastChampRowHtml(c) {
  const season = c && c.season != null ? c.season : '';
  return `<div class="past-champ-row flex flex-wrap gap-2 items-center">
    <input type="number" min="1" max="999" step="1" class="pc-season w-20 bg-black border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white" placeholder="#" value="${escHtml(season)}" />
    <input type="text" maxlength="${SEASON_NAME_MAX}" class="pc-label w-40 bg-black border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white" placeholder="${escHtml(season ? defaultSeasonLabel(season) : 'Season name')}" value="${escHtml((c && c.label) || '')}" />
    <input type="text" maxlength="${CHAMPION_NAME_MAX}" class="pc-name flex-1 min-w-[8rem] bg-black border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white" placeholder="Champion" value="${escHtml((c && c.name) || '')}" />
    <button type="button" class="pc-remove text-xs text-red-400 hover:text-red-300 px-2" title="Remove entry">Remove</button>
  </div>`;
}

function renderPastChampionsEditor(force) {
  const el = document.getElementById('past-champs-editor');
  if (!el) return;
  if (el.dataset.dirty && !force) return; // don't wipe unsaved edits on refresh
  el.innerHTML = getPastChampions().slice().reverse().map(pastChampRowHtml).join('') ||
    '<p class="text-gray-500 text-sm pc-empty">No entries yet.</p>';
  delete el.dataset.dirty;
}

function wirePastChampionsEditor() {
  const el = document.getElementById('past-champs-editor');
  if (!el || el.dataset.wired) return;
  el.dataset.wired = '1';
  el.addEventListener('input', () => { el.dataset.dirty = '1'; });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.pc-remove');
    if (!b) return;
    b.closest('.past-champ-row')?.remove();
    el.dataset.dirty = '1';
  });
  document.getElementById('past-champs-add')?.addEventListener('click', () => {
    el.querySelector('.pc-empty')?.remove();
    const next = Math.max(0, ...[...el.querySelectorAll('.pc-season')].map(i => parseInt(i.value, 10) || 0)) + 1;
    el.insertAdjacentHTML('afterbegin', pastChampRowHtml({ season: next, name: '' }));
    el.dataset.dirty = '1';
  });
  document.getElementById('past-champs-save')?.addEventListener('click', savePastChampionsFromEditor);
  const sn = document.getElementById('season-name-input');
  sn?.addEventListener('input', () => { sn.dataset.dirty = '1'; });
  document.getElementById('season-name-save')?.addEventListener('click', saveSeasonName);
}

// Reads the editor rows. Returns { list } or { error }.
function readPastChampionsEditor() {
  const el = document.getElementById('past-champs-editor');
  const rows = el ? [...el.querySelectorAll('.past-champ-row')] : [];
  const list = [];
  const seen = new Set();
  for (const r of rows) {
    const seasonRaw = (r.querySelector('.pc-season')?.value || '').trim();
    const label = r.querySelector('.pc-label')?.value || '';
    const name = r.querySelector('.pc-name')?.value || '';
    if (!seasonRaw && !label.trim() && !name.trim()) continue; // empty row
    const season = Number(seasonRaw);
    if (!/^\d+$/.test(seasonRaw) || season < 1 || season > 999) return { error: 'Every entry needs a season # (a whole number from 1 to 999).' };
    if (!name.trim()) return { error: 'Season #' + season + ' needs a champion name (or remove the entry).' };
    if (seen.has(season)) return { error: 'Season #' + season + ' is listed twice. Each season # can be used once.' };
    seen.add(season);
    list.push(normalizePastChampion({ season, name, label }));
  }
  list.sort((a, b) => a.season - b.season);
  return { list };
}

async function savePastChampionsFromEditor() {
  if (guardReadOnly('edit past champions')) return;
  if (!isCommissioner()) return alert('Only the commissioner can edit past champions.');
  const msg = document.getElementById('past-champs-msg');
  const res = readPastChampionsEditor();
  if (res.error) return alert(res.error);
  const before = getPastChampions();
  const removed = before.filter(b => !res.list.some(c => c.season === b.season));
  if (removed.length && !confirm('Remove ' + removed.map(c => pastChampionLabel(c) + ' (' + c.name + ')').join(', ') + ' from Past Champions?')) return;
  const { error } = await window.supabaseClient.from('settings').upsert({ key: 'past_champions', value: JSON.stringify(res.list) });
  if (error) { if (msg) { msg.textContent = 'Could not save: ' + error.message; msg.className = 'text-sm mt-2 text-red-400'; } return; }
  data.pastChampions = res.list;
  renderPastChampionsEditor(true);
  renderPastChampions();
  if (msg) { msg.textContent = 'Past Champions saved (' + res.list.length + ' entries).'; msg.className = 'text-sm mt-2 text-emerald-400'; }
}

// ---- Start New Season: champion of the ending season + next season name ----
// #1 in the Overall standings, using the same rule as renderStandings(): every team
// with a division (not the viewer), purged teams below non-purged, then points high
// to low. Returns null when there are no teams, or { pin, name, pts, tie, tied: [names] };
// tie = true when two or more teams share first place (no pre-fill then).
function overallStandingsLeader() {
  const rows = Object.entries(data.users || {})
    .filter(([_, u]) => u && u.division && !u.readOnly)
    .map(([pin, u]) => ({ pin, name: u.name, pts: Number((data.points || {})[pin]) || 0, purged: !!u.purged }))
    .sort((a, b) => (a.purged !== b.purged ? (a.purged ? 1 : -1) : b.pts - a.pts));
  if (!rows.length) return null;
  const top = rows[0];
  const tied = rows.filter(r => r.purged === top.purged && r.pts === top.pts);
  return { pin: top.pin, name: top.name, pts: top.pts, tie: tied.length > 1, tied: tied.map(r => r.name) };
}

function updateNewSeasonChampionHint() {
  const sel = document.getElementById('nsn-champion');
  const hint = document.getElementById('nsn-champion-hint');
  const disp = document.getElementById('nsn-champion-display');
  if (!sel) return;
  const pin = sel.value;
  const u = pin && pin !== '__none' ? data.users[pin] : null;
  if (disp) {
    disp.disabled = !u;
    if (!u) disp.value = '';
    else if (!disp.dataset.dirty || disp.dataset.forPin !== pin) { disp.value = championDisplayName(u); disp.dataset.forPin = pin; delete disp.dataset.dirty; }
  }
  if (hint) {
    const lead = overallStandingsLeader();
    if (!lead) hint.textContent = '';
    else if (lead.tie) hint.textContent = 'Tied for #1 in the Overall standings: ' + lead.tied.join(', ') + ' (' + lead.pts + ' pts). Pick the champion.';
    else hint.textContent = '#1 in the Overall standings right now: ' + lead.name + ' (' + lead.pts + ' pts)' + (sel.dataset.dirty ? '.' : ' \u2014 pre-filled.');
  }
}

function fillNewSeasonChampionAndName() {
  const sel = document.getElementById('nsn-champion');
  if (sel) {
    // Pre-fill with #1 in the Overall standings (none on a tie) until Devin picks.
    const lead = overallStandingsLeader();
    const keep = sel.dataset.dirty ? sel.value : (lead && !lead.tie ? lead.pin : '');
    const teams = Object.entries(data.users || {})
      .filter(([pin, u]) => pin !== 'doublej' && u && !u.readOnly)
      .sort((a, b) => String(a[1].name).localeCompare(String(b[1].name)));
    sel.innerHTML = '<option value="">Choose the champion\u2026</option>' +
      teams.map(([pin, u]) => `<option value="${escHtml(pin)}">${escHtml(u.name)}</option>`).join('') +
      '<option value="__none">Don\u2019t record a champion</option>';
    sel.value = keep;
    if (sel.value !== keep) sel.value = '';
    if (!sel.dataset.wired) {
      sel.dataset.wired = '1';
      sel.addEventListener('change', () => { sel.dataset.dirty = '1'; updateNewSeasonChampionHint(); });
      const disp = document.getElementById('nsn-champion-display');
      disp?.addEventListener('input', () => { disp.dataset.dirty = '1'; });
    }
    updateNewSeasonChampionHint();
  }
  const nameInp = document.getElementById('nsn-season-name');
  if (nameInp && !nameInp.dataset.dirty && document.activeElement !== nameInp) {
    const cur = getSeasonName();
    nameInp.value = suggestNextSeasonName(cur, outgoingSeasonNumber(cur, getPastChampions()));
    if (!nameInp.dataset.wired) { nameInp.dataset.wired = '1'; nameInp.addEventListener('input', () => { nameInp.dataset.dirty = '1'; }); }
  }
}

// Reads the current past_champions row straight from the database (falls back to
// the defaults when the row doesn't exist yet). Returns { list } or { error }.
async function fetchPastChampionsFresh() {
  const { data: row, error } = await window.supabaseClient.from('settings').select('value').eq('key', 'past_champions').maybeSingle();
  if (error) return { error: error.message };
  if (!row) return { list: DEFAULT_PAST_CHAMPIONS.map(c => ({ ...c })) };
  const list = parsePastChampions(row.value);
  if (!list) return { error: 'The saved Past Champions list could not be read. Fix it in the Past Champions editor first.' };
  return { list };
}


let purgeCheckInterval = null;
document.addEventListener('DOMContentLoaded', async () => {

  // ALWAYS show login until enterApp succeeds — hiding it first caused a blank page
  document.getElementById('login-screen')?.classList.remove('hidden');
  document.getElementById('app')?.classList.add('hidden');

  // Login button + Enter-key binding lives in the "emergency login" block
  // near the bottom of this file (window.tryLogin). It used to also be
  // bound here, which meant every click ran login() -> loadAllData() ->
  // enterApp() TWICE (including the commissioner's show-results draft
  // check firing twice per login). Don't rebind it here.


  try {
    await loadAllData();
  } catch (e) {
    console.error('Initial loadAllData', e);
    const err = document.getElementById('login-error');
    if (err) {
      err.textContent = 'Could not load league data: ' + (e.message || e);
      err.classList.remove('hidden');
    }
  }
  let restored = false;
  try { restored = await restoreSession(); } catch (e) { console.warn('restoreSession', e); }
  if (restored && data.users[currentUser]) {
    try { enterApp(); } catch (e) {
      console.error(e);
      document.getElementById('login-screen')?.classList.remove('hidden');
    }
  } else if (restored) {
    currentUser = null; // team no longer exists
    clearSession();
  }
  // Restore finished: drop the pre-paint hold (login shows again if it was not restored)
  document.documentElement.classList.remove('aew-restoring');


  document.getElementById('wheel-live-ok')?.addEventListener('click', () => {
    document.getElementById('wheel-live-modal')?.classList.add('hidden');
  });
  document.getElementById('wheel-replay-btn')?.addEventListener('click', replayLastWheel);
  document.getElementById('logout-btn')?.addEventListener('click', logout);
  document.getElementById('refresh-btn')?.addEventListener('click', () => softRefresh(true));
  document.getElementById('save-scores')?.addEventListener('click', saveScores);
  document.getElementById('edit-roster-team')?.addEventListener('change', loadEditRosterText);
  document.getElementById('edit-roster-reload')?.addEventListener('click', loadEditRosterText);
  document.getElementById('edit-roster-save')?.addEventListener('click', saveEditRoster);
  document.getElementById('edit-roster-size-btn')?.addEventListener('click', setRosterSize);
  document.getElementById('fantasy-champ-save')?.addEventListener('click', saveFantasyChampion);
  document.getElementById('change-pin-btn')?.addEventListener('click', changePin);
  document.getElementById('save-champions')?.addEventListener('click', saveChampions);
  document.getElementById('fo-award-btn')?.addEventListener('click', awardForeignObject);
  document.getElementById('fo-activate-player')?.addEventListener('change', () => { fillActivateFOTypes(); fillActivateFOExtra(); });
  document.getElementById('fo-activate-type')?.addEventListener('change', fillActivateFOExtra);
  document.getElementById('fo-activate-btn')?.addEventListener('click', activateForeignObject);
  document.getElementById('fo-held-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.fo-clear-held');
    if (!btn) return;
    const pin = btn.dataset.pin;
    const type = btn.dataset.fo;
    const name = data.users[pin]?.name || pin;
    if (!confirm('Clear ' + (FO_TYPES[type]?.name || type) + ' from ' + name + '?')) return;
    const res = await removeHeldFO(pin, type);
    if (!res.ok) return alert('Could not clear: ' + res.error);
    renderForeignObjects();
  });
  document.getElementById('wp-save-btn')?.addEventListener('click', async () => {
    const name = (document.getElementById('wp-name')?.value || '').trim();
    const pts = parseInt(document.getElementById('wp-points')?.value, 10);
    const msg = document.getElementById('wp-msg');
    if (!name || isNaN(pts)) {
      if (msg) { msg.textContent = 'Enter name and points'; msg.className = 'text-sm text-red-400'; }
      return;
    }
    const runOne = async (list) => {
      const result = await saveWrestlerPointsBulk(list);
      await loadWrestlerPoints();
      await loadPortraits();
      showWrestlerSaveResult(msg, result, runOne);
    };
    await loadWrestlerAliases();
    const res1 = await resolveWrestlerNamesInteractive([name], msg);
    if (res1.cancelled) return;
    await runOne([{ name: res1.map[name] || name, points: pts }]);
    document.getElementById('wp-name').value = '';
    document.getElementById('wp-points').value = '';
  });

  document.getElementById('wp-bulk-btn')?.addEventListener('click', async () => {
    const text = document.getElementById('wp-bulk')?.value || '';
    const updates = [];
    text.split('\n').forEach(line => {
      line = line.trim();
      if (!line) return;
      const m = line.match(/^(.+?)(?:\s*[:,=]\s*|\s+)(-?\d+)$/);
      if (m) updates.push({ name: m[1].trim(), points: parseInt(m[2], 10) });
      else updates.push({ name: line, points: NaN, raw: line }); // never silently skip a line
    });
    if (!updates.length) return alert('No lines to save (format: Name 12)');
    const msg = document.getElementById('wp-msg');
    await loadWrestlerAliases();
    const parsedOk = updates.filter(u => !isNaN(u.points));
    const res = await resolveWrestlerNamesInteractive(parsedOk.map(u => u.name), msg);
    if (res.cancelled) return;
    updates.forEach(u => { if (!isNaN(u.points) && res.map[u.name.trim()]) u.name = res.map[u.name.trim()]; });
    const run = async (list) => {
      if (msg) { msg.textContent = 'Saving ' + list.length + ' wrestlers...'; msg.className = 'text-sm text-yellow-400'; }
      const result = await saveWrestlerPointsBulk(list);
      await loadWrestlerPoints();
      await loadPortraits();
      showWrestlerSaveResult(msg, result, run);
    };
    await run(updates);
  });

  document.getElementById('save-autopick')?.addEventListener('click', saveAutopickList);
  document.getElementById('autopick-list')?.addEventListener('input', refreshTargetButtons);
  document.getElementById('draft-fight-save')?.addEventListener('click', saveDraftFightUrl);
  document.getElementById('draft-fight-parse')?.addEventListener('click', applyDraftFightPaste);
  document.getElementById('draft-fight-lock')?.addEventListener('click', lockDraftFightOrder);
  
  document.getElementById('draft-generate-order')?.addEventListener('click', () => {
    const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
    generateDraftOrder(div);
  });
  document.getElementById('draft-start')?.addEventListener('click', () => {
    const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
    if (confirm('Start ' + div.toUpperCase() + ' draft? This clears any previous picks for that division.')) startDraft(div);
  });
  document.getElementById('draft-pause')?.addEventListener('click', () => {
    const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
    setDraftStatus(div, 'paused');
  });
  document.getElementById('draft-resume')?.addEventListener('click', () => {
    const div = document.getElementById('draft-div-select')?.value || getLeagueDivisions()[0] || 'east';
    setDraftStatus(div, 'active');
  });
  document.getElementById('draft-div-select')?.addEventListener('change', () => renderDraft());
  document.getElementById('draft-set-schedule')?.addEventListener('click', setDraftSchedule);
  document.getElementById('goto-draft-tab')?.addEventListener('click', () => showTab('draft'));
  document.getElementById('broadcast-send')?.addEventListener('click', sendBroadcast);
  document.getElementById('red-alert-ok')?.addEventListener('click', ackCurrentAlert);
  document.getElementById('view-pending-trades')?.addEventListener('click', () => {
    if (data.users[currentUser]?.isCommissioner) {
      showTab('commissioner');
      document.getElementById('commish-trade-queue')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      showTab('transactions');
      document.getElementById('tx-tab-rosters')?.click();
    }
  });

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  // Waiver claim submit

  document.getElementById('clear-claim')?.addEventListener('click', clearAllWaiverClaims);
  document.getElementById('submit-claim')?.addEventListener('click', () => saveWaiverClaims());

  // Commissioner buttons
  document.getElementById('save-roster')?.addEventListener('click', async () => {
    const text = document.getElementById('roster-upload').value;
    const names = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    await saveMasterRoster(names);
    document.getElementById('roster-count').textContent = `${names.length} wrestlers currently in the pool`;
    alert(`Saved ${names.length} wrestlers to the master pool.`);
  });

  document.getElementById('add-wrestler-btn')?.addEventListener('click', async () => {
    const input = document.getElementById('add-wrestler-name');
    const msg = document.getElementById('add-wrestler-msg');
    const name = (input?.value || '').trim();
    if (!name) {
      if (msg) { msg.textContent = 'Enter a wrestler name'; msg.className = 'text-sm mt-2 text-red-400'; }
      return;
    }
    if (data.masterRoster.some(w => w.toLowerCase() === name.toLowerCase())) {
      if (msg) { msg.textContent = `"${name}" is already in the master pool`; msg.className = 'text-sm mt-2 text-yellow-400'; }
      return;
    }
    const ok = await addMasterWrestler(name);
    if (ok) {
      input.value = '';
      document.getElementById('roster-upload').value = data.masterRoster.join('\n');
      document.getElementById('roster-count').textContent = `${data.masterRoster.length} wrestlers currently in the pool`;
      if (msg) {
        msg.textContent = `Added "${name}" to the master pool`;
        msg.className = 'text-sm mt-2 text-emerald-400';
        setTimeout(() => { msg.textContent = ''; }, 4000);
      }
    }
  });

  
  document.getElementById('portrait-pack')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    const msg = document.getElementById('portrait-pack-msg');
    if (msg) { msg.textContent = 'Uploading ' + files.length + ' images...'; msg.className = 'text-sm text-yellow-400'; }
    let matched = 0, skipped = 0;
    for (const file of files) {
      const base = normalizeImageBasename(file.name);
      const wrestler = findRosterNameForBasename(base);
      if (!wrestler) { skipped++; continue; }
      try {
        const url = await fileToDataUrl(file, 256, 600 * 1024);
        const ok = await savePortraitToDb(wrestler, url);
        if (ok) matched++; else skipped++;
      } catch (err) {
        skipped++;
      }
    }
    if (msg) {
      msg.textContent = 'Matched ' + matched + ' portrait(s).' + (skipped ? ' ' + skipped + ' skipped.' : '');
      msg.className = 'text-sm text-emerald-400';
    }
    renderMyTeam();
    renderWaiver();
    renderLeagueRosters();
  });

  document.getElementById('prior-pts-save')?.addEventListener('click', async () => {
    const text = document.getElementById('prior-pts-bulk')?.value || '';
    const updates = [];
    text.split('\n').forEach(line => {
      line = line.trim();
      if (!line) return;
      const m = line.match(/^(.+)\s+(-?\d+)$/);
      if (m) updates.push({ name: m[1].trim(), prior_points: parseInt(m[2], 10) });
    });
    const msg = document.getElementById('prior-pts-msg');
    if (!updates.length) {
      if (msg) { msg.textContent = 'No valid lines (format: Name 12)'; msg.className = 'text-sm text-red-400'; }
      return;
    }
    if (msg) { msg.textContent = 'Saving...'; msg.className = 'text-sm text-yellow-400'; }
    const result = await savePriorPointsBulk(updates);
    if (msg) {
      if (result.ok) {
        msg.textContent = 'Saved prior-season points for ' + result.saved + ' wrestlers. They appear in the Draft room.';
        msg.className = 'text-sm text-emerald-400';
      } else {
        msg.textContent = 'Error: ' + (result.error || 'failed') + ' — run the prior_points SQL if you have not yet.';
        msg.className = 'text-sm text-red-400';
      }
    }
  });
  
  document.getElementById('season-dates-save')?.addEventListener('click', async () => {
    const start = document.getElementById('season-start-date')?.value || '';
    const end = document.getElementById('season-end-date')?.value || '';
    const msg = document.getElementById('season-dates-msg');
    await saveSeasonDates(start, end);
    if (msg) { msg.textContent = 'Season dates saved'; msg.className = 'text-sm text-emerald-400'; }
    renderSeasonDatesBanner();
  });
  document.getElementById('cal-ev-add')?.addEventListener('click', async () => {
    const name = (document.getElementById('cal-ev-name')?.value || '').trim();
    const event_type = document.getElementById('cal-ev-type')?.value || 'other';
    const event_date = document.getElementById('cal-ev-date')?.value || null;
    const notes = (document.getElementById('cal-ev-notes')?.value || '').trim();
    const msg = document.getElementById('cal-ev-msg');
    const editId = (document.getElementById('cal-ev-id')?.value || '').trim();

    if (!name) {
      if (msg) { msg.textContent = 'Name required'; msg.className = 'text-sm text-red-400'; }
      return;
    }
    if (!event_date && ['weekly_tv', 'special_tv', 'ppv'].includes(event_type)) {
      if (msg) { msg.textContent = 'Date required — pick a date before saving'; msg.className = 'text-sm text-red-400'; }
      return;
    }

    const payload = {
      name,
      event_type: normalizeEventType(event_type),
      frequency: 'once',
      day_of_week: null,
      event_date: event_date || null,
      notes
    };

    try {
      if (msg) { msg.textContent = 'Saving…'; msg.className = 'text-sm text-gray-400'; }
      if (editId) {
        await updateCalendarEvent(editId, payload);
        if (msg) { msg.textContent = 'Event updated'; msg.className = 'text-sm text-emerald-400'; }
      } else {
        await addCalendarEvent(payload);
        if (msg) { msg.textContent = 'Event saved: ' + name; msg.className = 'text-sm text-emerald-400'; }
      }
      clearCalEventForm();
      await loadCalendarEvents();
      renderCalendarAdmin();
      renderCalendar();
    } catch (err) {
      console.error('calendar save failed', err);
      const text = (err && (err.message || err.error_description || err.details)) || String(err);
      if (msg) { msg.textContent = 'Save failed: ' + text; msg.className = 'text-sm text-red-400'; }
      alert('Could not save calendar event:\n' + text);
    }
  });
  document.getElementById('cal-ev-cancel')?.addEventListener('click', () => {
    clearCalEventForm();
    const msg = document.getElementById('cal-ev-msg');
    if (msg) msg.textContent = '';
  });

  
  document.getElementById('wrestler-rename-btn')?.addEventListener('click', async () => {
    const from = document.getElementById('wrestler-rename-from')?.value || '';
    const to = document.getElementById('wrestler-rename-to')?.value || '';
    const msg = document.getElementById('wrestler-rename-msg');
    if (!confirm('Rename "' + from + '" to "' + to + '" everywhere?')) return;
    if (msg) { msg.textContent = 'Working...'; msg.className = 'text-sm text-yellow-400'; }
    const res = await renameWrestlerEverywhere(from, to);
    if (msg) {
      msg.textContent = res.ok ? 'Renamed successfully' : (res.error || 'Failed');
      msg.className = 'text-sm ' + (res.ok ? 'text-emerald-400' : 'text-red-400');
    }
    if (res.ok) {
      document.getElementById('wrestler-rename-from').value = '';
      document.getElementById('wrestler-rename-to').value = '';
      fillWrestlerNameList();
      const upload = document.getElementById('roster-upload');
      if (upload) upload.value = (data.masterRoster || []).join('\\n');
      renderStandings();
      renderMyTeam();
    }
  });
  document.getElementById('wrestler-delete-btn')?.addEventListener('click', async () => {
    const name = document.getElementById('wrestler-delete-name')?.value || '';
    const msg = document.getElementById('wrestler-delete-msg');
    if (!name.trim()) return;
    if (!confirm('Delete "' + name + '" from the league pool, points, and all rosters?')) return;
    if (msg) { msg.textContent = 'Working...'; msg.className = 'text-sm text-yellow-400'; }
    const res = await deleteWrestlerEverywhere(name);
    if (msg) {
      msg.textContent = res.ok ? 'Deleted' : (res.error || 'Failed');
      msg.className = 'text-sm ' + (res.ok ? 'text-emerald-400' : 'text-red-400');
    }
    if (res.ok) {
      document.getElementById('wrestler-delete-name').value = '';
      fillWrestlerNameList();
      const upload = document.getElementById('roster-upload');
      if (upload) upload.value = (data.masterRoster || []).join('\\n');
    }
  });

  // Trade block toggles on My Team
  document.getElementById('my-team-content')?.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'my-team-name-save') {
      const input = document.getElementById('my-team-name-input');
      const msg = document.getElementById('my-team-name-msg');
      const res = await saveTeamName(currentUser, input?.value || '');
      if (msg) {
        msg.textContent = res.ok ? 'Team name saved' : 'Save failed';
        msg.className = 'text-xs ' + (res.ok ? 'text-emerald-400' : 'text-red-400');
      }
      if (res.ok) {
        renderMyTeam();
        renderStandings();
        renderLeagueRosters();
      }
      return;
    }
    const btn = e.target.closest('[data-trade-block]');
    if (!btn) return;
    const w = btn.getAttribute('data-trade-block');
    try {
      await toggleTradeBlock(w);
      renderMyTeam();
      renderLeagueRosters();
    } catch (err) {
      alert('Trade block failed: ' + (err.message || err) + '\nRun trade_blocks SQL if needed.');
    }
  });
  
  document.getElementById('purge-schedule-save')?.addEventListener('click', async () => {
    if (guardReadOnly && guardReadOnly('schedule purge')) return;
    const d = document.getElementById('purge-date')?.value || '';
    const t = document.getElementById('purge-time')?.value || '';
    const n = document.getElementById('purge-notes')?.value || '';
    if (d && !t) {
      alert('Pick a time for the purge, or clear the date to unschedule.');
      return;
    }
    await savePurgeSchedule(d, t, n);
    const msg = document.getElementById('purge-schedule-msg');
    if (msg) {
      msg.textContent = d ? ('Purge auto-scheduled for ' + d + ' ' + t) : 'Purge schedule cleared';
      msg.className = 'text-sm mb-4 text-emerald-400';
    }
    renderStandings();
  });
  document.getElementById('purge-run-btn')?.addEventListener('click', () => runPurgeNow());

  document.getElementById('spin-wheel')?.addEventListener('click', spinWheel);
  document.getElementById('div-setup-count')?.addEventListener('change', renderDivisionSetupNames);
  document.getElementById('div-setup-count')?.addEventListener('input', renderDivisionSetupNames);
  document.getElementById('div-setup-save')?.addEventListener('click', saveDivisionSetup);
  document.getElementById('start-new-season-btn')?.addEventListener('click', startNewSeason);
  document.getElementById('nsn-div-count')?.addEventListener('change', renderNewSeasonDivisionForm);
  document.getElementById('nsn-div-count')?.addEventListener('input', renderNewSeasonDivisionForm);
  document.getElementById('season-lineup-save')?.addEventListener('click', saveSeasonLineup);
  document.getElementById('season-add-btn')?.addEventListener('click', addLeagueTeam);
  document.getElementById('reset-pin-btn')?.addEventListener('click', commishResetPin);
  document.getElementById('flip-coin')?.addEventListener('click', flipCoin);
  document.getElementById('process-waivers')?.addEventListener('click', processWaivers);

  // CSV upload
  const csvInput = document.getElementById('roster-csv');
  if (csvInput) {
    csvInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        const text = ev.target.result;
        const names = text.split(/\r?\n/)
          .map(line => line.split(',')[0].replace(/^"|"$/g, '').trim())
          .filter(name => name.length > 0 && name.toLowerCase() !== 'name' && name.toLowerCase() !== 'wrestler');
        document.getElementById('roster-upload').value = names.join('\n');
        await saveMasterRoster(names);
        document.getElementById('roster-count').textContent = `${names.length} wrestlers currently in the pool`;
        alert(`Loaded ${names.length} wrestlers from file.`);
      };
      reader.readAsText(file);
    });
  }
});



// ----- Auto draft persistence (settings table — Devin never touches Supabase) -----
async function savePendingShowDraft(draft) {
  if (!window.supabaseClient || !draft) return;
  const payload = {
    meta: draft.meta,
    matches: draft.matches,
    pointsMap: draft.pointsMap,
    playerBonuses: draft.playerBonuses,
    savedAt: new Date().toISOString()
  };
  await window.supabaseClient.from('settings').upsert({
    key: 'pending_show_import',
    value: JSON.stringify(payload)
  });
}

async function clearPendingShowDraft() {
  if (!window.supabaseClient) return;
  try {
    await window.supabaseClient.from('settings').delete().eq('key', 'pending_show_import');
  } catch (e) {}
  try {
    await window.supabaseClient.from('settings').upsert({ key: 'pending_show_import', value: '' });
  } catch (e) {}
  try {
    const meta = currentShowImport && currentShowImport.meta;
    const stamp = (meta && (meta.showDate || '') + '|' + (meta.showLabel || '')) || new Date().toISOString().slice(0,10);
    await window.supabaseClient.from('settings').upsert({ key: 'dismissed_show_import', value: stamp });
  } catch (e) {}
}

async function loadPendingShowDraft() {
  if (!window.supabaseClient) return null;
  try {
    const { data: row } = await window.supabaseClient
      .from('settings')
      .select('value')
      .eq('key', 'pending_show_import')
      .maybeSingle();
    if (!row?.value || row.value === '' || row.value === '{}') return null;
    const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    if (!parsed?.matches) return null;
    return parsed;
  } catch (e) {
    console.warn('loadPendingShowDraft', e);
    return null;
  }
}

/** Recompute player tag/rivalry bonuses from CURRENT rosters */
function recomputePlayerBonuses(matches) {
  const playerBonuses = {};
  Object.entries(data.users || {}).forEach(([pin, u]) => {
    if (!u.division || u.purged) return;
    const roster = u.roster || [];
    let total = 0;
    const breakdown = [];
    (matches || []).forEach((match, i) => {
      const sides = match.sides || [match.winners || [], match.losers || []];
      const b = computePlayerMatchBonuses(roster, sides);
      if (b.points > 0) {
        total += b.points;
        breakdown.push(`Match ${i + 1}: ` + b.breakdown.join('; '));
      }
    });
    if (total > 0) playerBonuses[pin] = { points: total, breakdown, name: u.name };
  });
  return playerBonuses;
}

async function promptCommissionerPendingDraft() {
  if (!isCommissioner()) return;
  const pending = await loadPendingShowDraft();
  if (!pending || !pending.matches?.length) return;
  try {
    const { data: drow } = await window.supabaseClient.from('settings').select('value').eq('key', 'dismissed_show_import').maybeSingle();
    const stamp = ((pending.meta && pending.meta.showDate) || '') + '|' + ((pending.meta && pending.meta.showLabel) || '');
    if (drow && drow.value && drow.value === stamp) return;
  } catch (e) {}
  // Edge function may send matches only — score here with hard-coded rules + live rosters
  if (pending.needsClientScore || !pending.pointsMap || !Object.keys(pending.pointsMap).length) {
    const isPpv = !!(pending.meta && pending.meta.isPpv);
    const scored = buildImportDraft(pending.matches, pending.meta || { showLabel: 'Show', isPpv, source: pending.meta?.source || 'auto' });
    pending.pointsMap = scored.pointsMap;
    pending.playerBonuses = scored.playerBonuses;
    pending.meta = scored.meta;
  } else {
    pending.playerBonuses = recomputePlayerBonuses(pending.matches);
  }
  currentShowImport = pending;
  openShowImportModal(pending);
}

/** Calendar shows that should have results (today or yesterday) */
function dueShowsForImport() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const iso = (d) => d.toISOString().slice(0, 10);
  const t = iso(today);
  const y = iso(yesterday);
  return (data.calendarEvents || []).filter(ev => {
    const type = normalizeEventType(ev.event_type);
    if (!['weekly_tv', 'special_tv', 'ppv'].includes(type)) return false;
    const d = String(ev.event_date || '').slice(0, 10);
    return d === t || d === y;
  });
}

async function tryAutoBuildDraftForDueShows() {
  if (!isCommissioner()) return;
  const existing = await loadPendingShowDraft();
  if (existing) {
    await promptCommissionerPendingDraft();
    return;
  }
  const due = dueShowsForImport();
  if (!due.length) return;
  // Try Edge Function if deployed (Ford sets this up once)
  try {
    const sb = window.supabaseClient;
    if (sb?.functions?.invoke) {
      // Supabase slug may be hyper-action (dashboard rename doesn't always change URL)
      let data = null, error = null;
      const payload = { shows: due.map(e => ({ name: e.name, date: e.event_date, type: e.event_type })) };
      ({ data, error } = await sb.functions.invoke('hyper-action', { body: payload }));
      if (error || !data) {
        ({ data, error } = await sb.functions.invoke('fetch-show-results', { body: payload }));
      }
      if (!error && data?.matches?.length) {
        const meta = {
          showLabel: data.showLabel || due[0].name,
          showDate: data.showDate || due[0].event_date,
          isPpv: normalizeEventType(due[0].event_type) === 'ppv',
          source: data.source || 'auto'
        };
        const draft = buildImportDraft(data.matches, meta);
        draft.playerBonuses = recomputePlayerBonuses(draft.matches);
        await savePendingShowDraft(draft);
        openShowImportModal(draft);
        return;
      }
    }
  } catch (e) {
    console.warn('auto fetch edge function', e);
  }
  // No auto results yet — banner on import panel
  const msg = document.getElementById('import-msg');
  if (msg) {
    msg.textContent = 'Due show(s): ' + due.map(e => e.name).join(', ') + ' — paste results below (or wait for auto-fetch). Bonuses use live rosters.';
    msg.className = 'text-sm text-amber-400';
  }
}

// ========== SHOW RESULTS IMPORT ==========
let currentShowImport = null; // { matches, pointsMap, playerBonuses, meta }

function titleTierFromName(titleName) {
  const t = (titleName || '').toLowerCase();
  if (!t) return 'none';
  if (t.includes('world') && !t.includes('trios') && !t.includes('tag')) return 'world';
  if (t.includes('tnt') || t.includes('tbs') || t.includes('international') || t.includes('continental') || t.includes('national') || t.includes('tag') || t.includes('trios')) return 'mid';
  if (t.includes('roh') || t.includes('njpw') || t.includes('iwgp') || t.includes('non-aew')) return 'non_aew';
  return 'mid'; // default title matches to midcard tier if unclear
}

/** Parse one line:
 *  "A, B def. C, D | multi | fall:A | title:TBS | tournament:additional"
 */
function parseResultLine(line, order) {
  line = (line || '').trim();
  if (!line || line.startsWith('#')) return null;
  const parts = line.split('|').map(p => p.trim());
  const main = parts[0];
  const m = main.match(/^(.+?)\s+def\.?\s+(.+)$/i);
  if (!m) return null;
  const winners = m[1].split(',').map(s => s.trim()).filter(Boolean);
  const losers = m[2].split(',').map(s => s.trim()).filter(Boolean);
  let isMulti = winners.length + losers.length >= 3;
  let fallWinner = winners[0];
  let titleName = '';
  let titleTier = 'none';
  let titleOutcome = 'none';
  let tournamentRound = 'none';
  let isTitle = false;

  parts.slice(1).forEach(p => {
    const low = p.toLowerCase();
    if (low === 'multi' || low.startsWith('multi')) isMulti = true;
    if (low.startsWith('fall:')) fallWinner = p.slice(5).trim();
    if (low.startsWith('title:')) {
      isTitle = true;
      titleName = p.slice(6).trim();
      titleTier = titleTierFromName(titleName);
      // default: first winner defended if (c) not specified — Devin can fix
      titleOutcome = 'defend';
      if (low.includes('new') || /and new/i.test(line)) titleOutcome = 'new';
    }
    if (low.startsWith('tournament:')) {
      const r = low.slice(11).trim();
      if (r.includes('final')) tournamentRound = 'finals';
      else if (r.includes('open')) tournamentRound = 'opening';
      else tournamentRound = 'additional';
    }
    if (low === 'newchamp' || low === 'titlechange') {
      isTitle = true;
      titleOutcome = 'new';
    }
  });

  const sides = [winners, losers];
  return {
    match_order: order,
    winners,
    losers,
    fall_winner: fallWinner,
    is_multi: isMulti,
    is_title_match: isTitle,
    title_name: titleName || null,
    title_tier: titleTier,
    title_outcome: titleOutcome,
    tournament_round: tournamentRound,
    sides
  };
}

function scoreMatchParticipants(match, isPpv) {
  const points = {}; // name -> { total, breakdown[] }
  const add = (name, result, extra) => {
    if (!name) return;
    const scored = scoreWrestlerInMatch({
      result,
      titleTier: match.is_title_match ? (match.title_tier || 'mid') : 'none',
      titleOutcome: match.is_title_match
        ? (result === 'win' ? (match.title_outcome || 'defend') : 'lose_title')
        : 'none',
      isPpv,
      isMultiPerson: !!match.is_multi,
      scoredTheFall: !!(match.fall_winner && name.toLowerCase() === match.fall_winner.toLowerCase()),
      tournamentRound: result === 'win' ? (match.tournament_round || 'none') : 'none'
    });
    if (!points[name]) points[name] = { total: 0, breakdown: [] };
    points[name].total += scored.total;
    points[name].breakdown.push(...scored.breakdown);
  };

  (match.winners || []).forEach(w => add(w, 'win'));
  (match.losers || []).forEach(w => add(w, 'lose'));
  return points;
}

function buildImportDraft(matches, meta) {
  const isPpv = !!meta.isPpv;
  const pointsMap = {};
  matches.forEach(match => {
    const scored = scoreMatchParticipants(match, isPpv);
    Object.entries(scored).forEach(([name, v]) => {
      if (!pointsMap[name]) pointsMap[name] = { total: 0, breakdown: [] };
      pointsMap[name].total += v.total;
      pointsMap[name].breakdown.push(...v.breakdown);
    });
  });

  // Player tag/rivalry bonuses across all matches
  const playerBonuses = {}; // pin -> { points, breakdown }
  Object.entries(data.users || {}).forEach(([pin, u]) => {
    if (!u.division) return;
    const roster = u.roster || [];
    let total = 0;
    const breakdown = [];
    matches.forEach((match, i) => {
      const b = computePlayerMatchBonuses(roster, match.sides || [match.winners, match.losers]);
      if (b.points > 0) {
        total += b.points;
        breakdown.push(`Match ${i + 1}: ` + b.breakdown.join('; '));
      }
    });
    if (total > 0) playerBonuses[pin] = { points: total, breakdown, name: u.name };
  });

  const rosterSet = new Set((data.masterRoster || []).map(n => n.toLowerCase()));
  Object.keys(pointsMap).forEach(name => {
    pointsMap[name].matched = !rosterSet.size || rosterSet.has(name.toLowerCase());
  });

  return { matches, pointsMap, playerBonuses, meta };
}

function openShowImportModal(draft) {
  currentShowImport = draft;
  const modal = document.getElementById('show-import-modal');
  if (!modal) return;
  document.getElementById('sim-title').textContent = 'SHOW RESULTS DRAFT — ' + (draft.meta.showLabel || 'Show');
  document.getElementById('sim-sub').textContent =
    (draft.meta.isPpv ? 'PPV' : 'TV') + ' · ' + (draft.meta.showDate || '') + ' · Source: ' + (draft.meta.source || 'paste');

  const mEl = document.getElementById('sim-matches');
  mEl.innerHTML = draft.matches.map((m, i) => {
    const title = m.is_title_match ? ` <span class="text-aew-gold">[${m.title_name || 'Title'}]</span>` : '';
    let fallControl = '';
    if (m.is_multi && (m.winners || []).length) {
      // Recaps rarely state who scored the fall in a scrapeable way, so this
      // is only ever a guess (defaults to the first parsed winner). Never
      // trust it silently — the commissioner confirms/corrects it here,
      // since it drives the "end multi-person match" bonus.
      const opts = m.winners.map(w =>
        `<option value="${w.replace(/"/g, '&quot;')}" ${w === m.fall_winner ? 'selected' : ''}>${w}</option>`
      ).join('');
      fallControl = ` · <span class="text-amber-400">pin:</span>
        <select class="sim-fall-select bg-black border border-amber-700 rounded px-1 py-0.5 text-xs" data-idx="${i}">${opts}</select>
        <span class="text-amber-500" title="Auto-detected guess — confirm this is right">(confirm)</span>`;
    }
    return `<div class="border border-gray-800 rounded-lg p-2">
      <div class="text-gray-400 text-xs">${i + 1}.${title}</div>
      <div>${(m.winners || []).join(', ')} <span class="text-gray-500">def.</span> ${(m.losers || []).join(', ')}</div>
      <div class="text-xs text-gray-500 mt-0.5">${m.is_multi ? 'multi' : 'singles'}${fallControl}${m.tournament_round && m.tournament_round !== 'none' ? ' · tournament:' + m.tournament_round : ''}</div>
    </div>`;
  }).join('') || '<p class="text-gray-500">No matches parsed</p>';

  mEl.querySelectorAll('.sim-fall-select').forEach(sel => {
    sel.addEventListener('change', (e) => {
      updateFallWinner(Number(e.target.dataset.idx), e.target.value);
    });
  });

  const pEl = document.getElementById('sim-points');
  const names = Object.keys(draft.pointsMap).sort((a, b) => draft.pointsMap[b].total - draft.pointsMap[a].total);
  pEl.innerHTML = names.map(name => {
    const p = draft.pointsMap[name];
    const warn = p.matched === false ? 'text-amber-400' : '';
    return `<div class="flex items-center gap-2 ${warn}">
      <span class="flex-1 truncate">${name}</span>
      <input type="number" class="sim-pts w-16 bg-black border border-gray-700 rounded px-2 py-1 text-sm" data-name="${name.replace(/"/g, '&quot;')}" value="${p.total}" />
      <span class="text-xs text-gray-500 w-40 truncate" title="${p.breakdown.join(', ')}">${p.breakdown.join(', ')}</span>
    </div>`;
  }).join('');

  const unmatched = names.filter(n => draft.pointsMap[n].matched === false);
  document.getElementById('sim-unmatched').textContent = unmatched.length
    ? 'Unmatched to master roster: ' + unmatched.join(', ')
    : '';

  const bEl = document.getElementById('sim-player-bonuses');
  const pins = Object.keys(draft.playerBonuses);
  bEl.innerHTML = pins.length
    ? pins.map(pin => {
        const b = draft.playerBonuses[pin];
        return `<div><strong>${b.name || pin}</strong> +${b.points} <span class="text-xs text-gray-500">${b.breakdown.join(' | ')}</span></div>`;
      }).join('')
    : '<p class="text-gray-500 text-xs">None (no tag/rivalry bonuses detected)</p>';

  document.getElementById('sim-msg').textContent = '';
  modal.classList.remove('hidden');
}

/** Commissioner corrected who actually scored the fall in a multi-person/tag
 *  match — recompute points from the match data (the "end multi-person
 *  match" bonus moves off the old guess and onto the confirmed wrestler),
 *  but keep any totals the commissioner already hand-edited this session. */
function updateFallWinner(matchIdx, name) {
  if (!currentShowImport || !currentShowImport.matches[matchIdx]) return;
  const match = currentShowImport.matches[matchIdx];
  match.fall_winner = name;

  // Preserve manual point overrides EXCEPT for wrestlers in this match —
  // their totals need to reflect the fall-winner change we just made, or a
  // stale override from earlier in the review would silently cancel it
  // back out with no indication anything reverted.
  const affected = new Set((match.winners || []).map(w => w.toLowerCase()));
  const prevOverrides = {};
  Object.entries(currentShowImport.pointsMap || {}).forEach(([n, p]) => {
    if (p.override && !affected.has(n.toLowerCase())) prevOverrides[n] = p;
  });

  const recomputed = buildImportDraft(currentShowImport.matches, currentShowImport.meta);
  Object.entries(prevOverrides).forEach(([n, p]) => {
    if (recomputed.pointsMap[n]) recomputed.pointsMap[n] = p;
  });

  currentShowImport.pointsMap = recomputed.pointsMap;
  currentShowImport.playerBonuses = recomputed.playerBonuses;
  openShowImportModal(currentShowImport);
}

function closeShowImportModal() {
  document.getElementById('show-import-modal')?.classList.add('hidden');
}

function readModalPointOverrides() {
  if (!currentShowImport) return;
  document.querySelectorAll('.sim-pts').forEach(inp => {
    const name = inp.dataset.name;
    const v = parseInt(inp.value, 10);
    if (name && currentShowImport.pointsMap[name] && !isNaN(v)) {
      currentShowImport.pointsMap[name].total = v;
      currentShowImport.pointsMap[name].override = true;
    }
  });
}

async function approveShowImport() {
  if (!isCommissioner()) return alert('Commissioner only');
  if (!currentShowImport) return;
  readModalPointOverrides();
  const msg = document.getElementById('sim-msg');
  try {
    if (msg) msg.textContent = 'Applying scores…';
    const sb = window.supabaseClient;

    // 0) every name must match a known wrestler (or Devin says "add as new") before anything saves
    await loadWrestlerAliases();
    const nameRes = await resolveWrestlerNamesInteractive(Object.keys(currentShowImport.pointsMap), msg);
    if (nameRes.cancelled) return;
    const remapped = {};
    for (const [n, p] of Object.entries(currentShowImport.pointsMap)) {
      const c = nameRes.map[String(n).trim()] || n;
      if (remapped[c]) { remapped[c] = { ...remapped[c], total: (remapped[c].total || 0) + (p.total || 0) }; }
      else remapped[c] = { ...p };
    }
    currentShowImport.pointsMap = remapped;
    if (msg) msg.textContent = 'Applying scores\u2026';

    // 1) wrestler_points upsert add
    for (const [name, p] of Object.entries(currentShowImport.pointsMap)) {
      if (!p.total) continue;
      const esc = String(name).trim().replace(/[\\%_]/g, m => '\\' + m);
      const { data: found, error: fErr } = await sb.from('wrestler_points').select('name, points, updated_at').ilike('name', esc).order('updated_at', { ascending: false, nullsFirst: false }).limit(1);
      if (fErr) throw new Error('Could not read points for ' + name + ': ' + fErr.message);
      const existing = (found || [])[0];
      const prev = existing?.points || 0;
      const next = prev + p.total;
      const { error: wErr } = existing
        ? await sb.from('wrestler_points').update({ points: next, updated_at: new Date().toISOString() }).eq('name', existing.name)
        : await sb.from('wrestler_points').insert({ name: String(name).trim(), points: next, updated_at: new Date().toISOString() });
      if (wErr) throw new Error('Could not save points for ' + name + ': ' + wErr.message);
    }

    // 2) team totals: sum points for wrestlers on each roster + player bonuses
    const scored = [];
    for (const [pin, u] of Object.entries(data.users || {})) {
      if (!u.division || u.purged) continue;
      let delta = 0;
      (u.roster || []).forEach(w => {
        const key = Object.keys(currentShowImport.pointsMap).find(n => n.toLowerCase() === String(w).toLowerCase());
        if (key) delta += currentShowImport.pointsMap[key].total || 0;
      });
      if (currentShowImport.playerBonuses[pin]) delta += currentShowImport.playerBonuses[pin].points;
      if (delta !== 0) {
        const newTotal = (data.points[pin] || 0) + delta;
        scored.push({ pin, newTotal, delta });
      }
    }

    for (const s of scored) {
      await sb.from('teams').update({ points: s.newTotal, last_delta: s.delta }).eq('pin', s.pin);
      data.points[s.pin] = s.newTotal;
      if (data.users[s.pin]) data.users[s.pin].lastDelta = s.delta;
    }

    // 3) optional log
    try {
      await sb.from('show_imports').insert({
        show_label: currentShowImport.meta.showLabel,
        show_date: currentShowImport.meta.showDate || null,
        source: currentShowImport.meta.source || 'paste',
        status: 'approved',
        approved_at: new Date().toISOString(),
        approved_by: currentUser,
        raw_json: { matches: currentShowImport.matches, points: currentShowImport.pointsMap, playerBonuses: currentShowImport.playerBonuses }
      });
    } catch (e) {
      console.warn('show_imports log skipped', e);
    }

    await clearPendingShowDraft();
    if (msg) msg.textContent = 'Approved. Standings updated.';
    closeShowImportModal();
    currentShowImport = null;
    await loadAllData();
    renderStandings();
    alert('Show scores approved and applied.');
  } catch (e) {
    console.error(e);
    if (msg) msg.textContent = 'Error: ' + (e.message || e);
    alert('Approve failed: ' + (e.message || e));
  }
}

function parsePasteToDraft() {
  const label = (document.getElementById('import-show-label')?.value || '').trim() || 'AEW Show';
  const date = document.getElementById('import-show-date')?.value || '';
  const isPpv = document.getElementById('import-is-ppv')?.value === 'ppv';
  const text = document.getElementById('import-paste')?.value || '';
  const lines = text.split(/\n+/);
  const matches = [];
  lines.forEach(line => {
    const m = parseResultLine(line, matches.length + 1);
    if (m) matches.push(m);
  });
  const msg = document.getElementById('import-msg');
  if (!matches.length) {
    if (msg) { msg.textContent = 'No matches parsed. Check format: Winner def. Loser | fall:Name'; msg.className = 'text-sm text-red-400'; }
    return;
  }
  const draft = buildImportDraft(matches, { showLabel: label, showDate: date, isPpv, source: 'paste' });
  draft.playerBonuses = recomputePlayerBonuses(matches);
  savePendingShowDraft(draft).catch(() => {});
  if (msg) { msg.textContent = `Parsed ${matches.length} matches. Rosters used for tag/rivalry bonuses. Review the draft.`; msg.className = 'text-sm text-emerald-400'; }
  openShowImportModal(draft);
}

function fillImportFromCalendar() {
  const sel = document.getElementById('import-from-cal');
  if (!sel) return;
  const id = sel.value;
  const ev = (data.calendarEvents || []).find(e => String(e.id) === String(id));
  if (!ev) return;
  const labelEl = document.getElementById('import-show-label');
  const dateEl = document.getElementById('import-show-date');
  const ppvEl = document.getElementById('import-is-ppv');
  if (labelEl) labelEl.value = ev.name || '';
  if (dateEl && ev.event_date) dateEl.value = String(ev.event_date).slice(0, 10);
  if (ppvEl) ppvEl.value = normalizeEventType(ev.event_type) === 'ppv' ? 'ppv' : 'tv';
}

function populateImportCalendarSelect() {
  const sel = document.getElementById('import-from-cal');
  if (!sel) return;
  const events = (data.calendarEvents || [])
    .filter(e => ['weekly_tv', 'special_tv', 'ppv'].includes(normalizeEventType(e.event_type)))
    .slice()
    .sort((a, b) => String(b.event_date || '').localeCompare(String(a.event_date || '')));
  sel.innerHTML = '<option value="">— select event —</option>' +
    events.map(e => `<option value="${e.id}">${e.name} (${e.event_date || 'no date'})</option>`).join('');
}

let _showImportUIWired = false;
function wireShowImportUI() {
  // Called from two places below (immediate + DOMContentLoaded) so the DOM
  // is definitely ready either way — but without this guard, that meant
  // every listener here got bound TWICE, including sim-approve. A single
  // click on Approve was calling approveShowImport() twice, which doubled
  // every wrestler's points and every team's score on every approval.
  if (_showImportUIWired) return;
  _showImportUIWired = true;
  document.getElementById('import-parse-btn')?.addEventListener('click', parsePasteToDraft);
  document.getElementById('import-from-cal')?.addEventListener('change', fillImportFromCalendar);
  document.getElementById('import-open-pending-btn')?.addEventListener('click', () => {
    if (currentShowImport) openShowImportModal(currentShowImport);
    else alert('No draft in memory. Paste results and click Parse & Score Draft.');
  });
  document.getElementById('sim-reject')?.addEventListener('click', async () => {
    closeShowImportModal();
    const draft = currentShowImport;
    currentShowImport = draft;
    await clearPendingShowDraft();
    currentShowImport = null;
    closeShowImportModal();
  });
  document.getElementById('sim-close-x')?.addEventListener('click', async () => {
    closeShowImportModal();
    await clearPendingShowDraft();
    currentShowImport = null;
  });
  document.getElementById('sim-save-edits')?.addEventListener('click', () => {
    readModalPointOverrides();
    document.getElementById('sim-msg').textContent = 'Edits kept in this session. Click APPROVE to apply.';
  });
  document.getElementById('sim-approve')?.addEventListener('click', approveShowImport);
}

// Hook into commissioner render
const _renderCommissionerOrig = typeof renderCommissioner === 'function' ? renderCommissioner : null;
if (_renderCommissionerOrig) {
  renderCommissioner = function() {
    _renderCommissionerOrig();
    try { populateImportCalendarSelect(); } catch (e) {}
  };
}

document.addEventListener('DOMContentLoaded', () => {
  try { wireShowImportUI(); } catch (e) { console.warn(e); }
});
try { wireShowImportUI(); } catch (e) {}

// After data loads, commissioner gets pending draft popup automatically
const _loadAllDataOrig = loadAllData;
loadAllData = async function() {
  await _loadAllDataOrig.apply(this, arguments);
  try {
    if (typeof isCommissioner === 'function' && isCommissioner()) {
      /* scrape auto-invoke disabled */
      /* old browser waiver auto-processing removed: the server runs waivers nightly at 3:00 AM ET */
    }
  } catch (e) {}
};




// ===== Emergency login (works even if DOMContentLoaded bootstrap glitches) =====
// One login at a time: the button is disabled while a login is in flight, and
// repeat clicks / Enter presses are ignored until it finishes.
let loginInFlight = false;
window.tryLogin = async function() {
  if (loginInFlight) return;
  loginInFlight = true;
  const btn = document.getElementById('login-btn');
  if (btn) btn.disabled = true;
  try {
    await runLoginAttempt();
  } finally {
    loginInFlight = false;
    if (btn) btn.disabled = false;
  }
};

async function runLoginAttempt() {
  const err = document.getElementById('login-error');
  const input = document.getElementById('pin-input');
  const pin = (input && input.value || '').trim().toLowerCase();
  const showErr = (m) => {
    if (err) { err.textContent = m; err.classList.remove('hidden'); }
    else alert(m);
  };
  try {
    if (!pin || pin.length > 10 || !/^[a-z0-9]+$/i.test(pin)) {
      showErr('PIN must be 1-10 letters or numbers only');
      return;
    }
    if (!window.supabaseClient) {
      showErr('Database client not ready. Hard refresh and try again.');
      return;
    }
    const res = await loginWithPin(pin);
    if (!res.ok) {
      showErr(res.error || 'Wrong PIN.');
      return;
    }
    if (input) input.value = '';
    if (err) err.classList.add('hidden');
    await loadAllData();
    if (!data.users[currentUser]) {
      currentUser = null; clearSession();
      showErr('Your team could not be loaded. Try again.');
      return;
    }
    enterApp();
    if (res.pinIsTeamId) setTimeout(nudgePinChange, 400);
  } catch (e) {
    console.error('tryLogin', e);
    showErr('Login failed: ' + (e.message || e));
  }
}

// The only click binding for the login button (index.html has no inline onclick).
document.getElementById('login-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  window.tryLogin();
});
document.getElementById('pin-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    window.tryLogin();
  }
});
