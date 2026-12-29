/* Team color palettes, by league, then team abbreviation.
 *
 * Each team carries arrays of colors keyed by role: `primary` and `secondary`
 * to start. The first entry in each array is the one to reach for; any more
 * are alternates. Abbreviations match the logo files in assets/icons/<league>/.
 *
 * Read with teamColor('nfl', 'BUF') → '#00338D', or
 * teamColor('nfl', 'BUF', 'secondary') → undefined until secondaries are set.
 *
 * ES5 global, like the rest of scripts/ — no modules.
 */
(function (global) {
  'use strict';

  var TEAM_COLORS = {
    nfl: {
      // AFC East
      BUF: { primary: ['#00338D'], secondary: [] }, // royal blue
      MIA: { primary: ['#008E97'], secondary: [] }, // aqua
      NE:  { primary: ['#002244'], secondary: [] }, // nautical blue
      NYJ: { primary: ['#125740'], secondary: [] }, // green
      // AFC North
      BAL: { primary: ['#241773'], secondary: [] }, // purple
      CIN: { primary: ['#FB4F14'], secondary: [] }, // orange
      CLE: { primary: ['#311D00'], secondary: [] }, // brown
      PIT: { primary: ['#101820'], secondary: [] }, // black
      // AFC South
      HOU: { primary: ['#03202F'], secondary: [] }, // steel blue
      IND: { primary: ['#002C5F'], secondary: [] }, // speed blue
      JAX: { primary: ['#006778'], secondary: [] }, // teal
      TEN: { primary: ['#0C2340'], secondary: [] }, // navy
      // AFC West
      DEN: { primary: ['#FB4F14'], secondary: [] }, // orange
      KC:  { primary: ['#E31837'], secondary: [] }, // red
      LV:  { primary: ['#A5ACAF'], secondary: [] }, // silver
      LAC: { primary: ['#0080C6'], secondary: [] }, // powder blue
      // NFC East
      DAL: { primary: ['#003594'], secondary: [] }, // royal blue
      NYG: { primary: ['#0B2265'], secondary: [] }, // dark blue
      PHI: { primary: ['#004C54'], secondary: [] }, // midnight green
      WSH: { primary: ['#5A1414'], secondary: [] }, // burgundy
      // NFC North
      CHI: { primary: ['#0B162A'], secondary: [] }, // navy
      DET: { primary: ['#0076B6'], secondary: [] }, // Honolulu blue
      GB:  { primary: ['#203731'], secondary: [] }, // dark green
      MIN: { primary: ['#4F2683'], secondary: [] }, // purple
      // NFC South
      ATL: { primary: ['#A71930'], secondary: [] }, // red
      CAR: { primary: ['#0085CA'], secondary: [] }, // Carolina blue
      NO:  { primary: ['#D3BC8D'], secondary: [] }, // old gold
      TB:  { primary: ['#D50A0A'], secondary: [] }, // red
      // NFC West
      ARI: { primary: ['#97233F'], secondary: [] }, // cardinal red
      LAR: { primary: ['#003594'], secondary: [] }, // royal
      SF:  { primary: ['#AA0000'], secondary: [] }, // red
      SEA: { primary: ['#002244'], secondary: [] }  // college navy
    }
  };

  // Other sources' spellings of the same team.
  var ALIASES = { nfl: { WAS: 'WSH', LA: 'LAR', JAC: 'JAX', OAK: 'LV', SD: 'LAC', STL: 'LAR' } };

  function teamPalette(league, abbr) {
    var lg = TEAM_COLORS[league];
    if (!lg || !abbr) return null;
    var key = String(abbr).toUpperCase();
    key = (ALIASES[league] && ALIASES[league][key]) || key;
    return lg[key] || null;
  }

  // The first color of `role` ('primary' by default), or undefined.
  function teamColor(league, abbr, role) {
    var p = teamPalette(league, abbr);
    var list = p && p[role || 'primary'];
    return list && list.length ? list[0] : undefined;
  }

  global.TEAM_COLORS = TEAM_COLORS;
  global.teamPalette = teamPalette;
  global.teamColor = teamColor;
})(window);
