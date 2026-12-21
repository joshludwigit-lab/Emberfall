(function () {
  window.Emberfall = window.Emberfall || {};

  // Legend:
  // '#' = outer border wall, '.' = open stone floor, 's' = 3x3 Corner Safe Zone (no PvP / has Shop!),
  // 'p' = decorative cover pillar (+2 AC), 'w' = shallow water (optional flavor, cost 1 in open mode),
  // 'm' = mossy turf, 'r' = central Wizard Sanctum crimson dais

  // 25 wide x 25 tall completely open arena!
  const ARENA = {
    id: 'emberfall_arena',
    name: 'Emberfall: The Open Realms',
    subtitle: 'Free-for-All — Hunt monsters, trade in corner shops, or strike down Malakor at any time!',
    theme: 'sanctum',
    width: 25,
    height: 25,
    rows: [
      '#########################',
      '#sss.................sss#',
      '#sss...m....m....m...sss#',
      '#sss.................sss#',
      '#.....p...........p.....#',
      '#..m......m...m......m..#',
      '#.......................#',
      '#...m...............m...#',
      '#......p.........p......#',
      '#........r.rrr.r........#',
      '#........rrRRRrr........#',
      '#...m....rrRRRrr....m...#',
      '#..p.....rrRRRrr.....p..#',
      '#...m....rrRRRrr....m...#',
      '#........rrRRRrr........#',
      '#........r.rrr.r........#',
      '#......p.........p......#',
      '#...m...............m...#',
      '#.......................#',
      '#..m......m...m......m..#',
      '#.....p...........p.....#',
      '#sss.................sss#',
      '#sss...m....m....m...sss#',
      '#sss.................sss#',
      '#########################',
    ],
    // Four 3x3 Safe Zones (each has a Shop + Respawn point + Teleport Portal!)
    safeZones: [
      { id: 'nw', name: 'Dawnmarket (NW)', x1: 1,  y1: 1,  x2: 3,  y2: 3,  shop: { x: 1,  y: 1  }, spawn: { x: 2,  y: 2  }, portal: { x: 3,  y: 3  }, color: '#fbbf24' },
      { id: 'ne', name: 'Starforge (NE)',  x1: 21, y1: 1,  x2: 23, y2: 3,  shop: { x: 23, y: 1  }, spawn: { x: 22, y: 2  }, portal: { x: 21, y: 3  }, color: '#60a5fa' },
      { id: 'sw', name: 'Mosshearth (SW)', x1: 1,  y1: 21, x2: 3,  y2: 23, shop: { x: 1,  y: 23 }, spawn: { x: 2,  y: 22 }, portal: { x: 3,  y: 21 }, color: '#4ade80' },
      { id: 'se', name: 'Emberkeep (SE)',  x1: 21, y1: 21, x2: 23, y2: 23, shop: { x: 23, y: 23 }, spawn: { x: 22, y: 22 }, portal: { x: 21, y: 21 }, color: '#f97316' },
    ],
    braziers: [
      { x: 4, y: 1 }, { x: 20, y: 1 },
      { x: 4, y: 23 }, { x: 20, y: 23 },
      { x: 9, y: 9 }, { x: 15, y: 9 },
      { x: 9, y: 15 }, { x: 15, y: 15 },
    ],
    evilWizardPos: { x: 12, y: 12 },
    // Initial monsters spread across the 25x25 arena: 16 Common (green), 10 Rare (blue), 5 Epic (purple)
    initialMonsters: [
      // COMMON / GREEN (16 — 4 per quadrant)
      { archetype: 'goblin',    x: 5,  y: 2  },
      { archetype: 'giant_rat', x: 8,  y: 2  },
      { archetype: 'slime',     x: 2,  y: 5  },
      { archetype: 'goblin',    x: 4,  y: 6  },
      { archetype: 'giant_rat', x: 16, y: 2  },
      { archetype: 'slime',     x: 19, y: 2  },
      { archetype: 'goblin',    x: 22, y: 5  },
      { archetype: 'giant_rat', x: 20, y: 6  },
      { archetype: 'slime',     x: 2,  y: 19 },
      { archetype: 'goblin',    x: 4,  y: 18 },
      { archetype: 'giant_rat', x: 5,  y: 22 },
      { archetype: 'slime',     x: 8,  y: 22 },
      { archetype: 'goblin',    x: 22, y: 19 },
      { archetype: 'giant_rat', x: 20, y: 18 },
      { archetype: 'slime',     x: 16, y: 22 },
      { archetype: 'goblin',    x: 19, y: 22 },
      // RARE / BLUE (10 — spread evenly around the mid arena)
      { archetype: 'skeleton_knight', x: 12, y: 4  },
      { archetype: 'orc_marauder',    x: 12, y: 20 },
      { archetype: 'crypt_spider',    x: 4,  y: 12 },
      { archetype: 'skeleton_knight', x: 20, y: 12 },
      { archetype: 'crypt_spider',    x: 8,  y: 6  },
      { archetype: 'orc_marauder',    x: 16, y: 6  },
      { archetype: 'skeleton_knight', x: 8,  y: 18 },
      { archetype: 'crypt_spider',    x: 16, y: 18 },
      { archetype: 'orc_marauder',    x: 6,  y: 14 },
      { archetype: 'skeleton_knight', x: 18, y: 10 },
      // EPIC / PURPLE (5 — ring around Malakor at 12,12)
      { archetype: 'shadow_wraith',  x: 12, y: 8  },
      { archetype: 'obsidian_golem', x: 16, y: 11 },
      { archetype: 'ember_drake',    x: 14, y: 16 },
      { archetype: 'shadow_wraith',  x: 10, y: 16 },
      { archetype: 'obsidian_golem', x: 8,  y: 11 },
    ],
    // Open spawn points for respawning monsters by tier
    spawnPools: {
      green: [
        { x: 5, y: 2 }, { x: 8, y: 2 }, { x: 16, y: 2 }, { x: 19, y: 2 },
        { x: 5, y: 22 }, { x: 8, y: 22 }, { x: 16, y: 22 }, { x: 19, y: 22 },
        { x: 2, y: 5 }, { x: 4, y: 6 }, { x: 22, y: 5 }, { x: 20, y: 6 },
        { x: 2, y: 19 }, { x: 4, y: 18 }, { x: 22, y: 19 }, { x: 20, y: 18 },
        { x: 12, y: 2 }, { x: 12, y: 22 }, { x: 2, y: 12 }, { x: 22, y: 12 },
      ],
      blue: [
        { x: 12, y: 4 }, { x: 12, y: 20 }, { x: 4, y: 12 }, { x: 20, y: 12 },
        { x: 8, y: 6 }, { x: 16, y: 6 }, { x: 8, y: 18 }, { x: 16, y: 18 },
        { x: 6, y: 14 }, { x: 18, y: 10 }, { x: 6, y: 10 }, { x: 18, y: 14 },
      ],
      purple: [
        { x: 12, y: 8 }, { x: 16, y: 11 }, { x: 14, y: 16 }, { x: 10, y: 16 },
        { x: 8, y: 11 }, { x: 12, y: 16 }, { x: 9, y: 14 }, { x: 15, y: 9 },
      ],
    },
    targetMonsterCounts: { green: 16, blue: 10, purple: 5 },
  };

  window.Emberfall.CAMPAIGN = {
    title: 'Emberfall: Free-for-All Dungeon Race',
    arena: ARENA,
  };
})();
