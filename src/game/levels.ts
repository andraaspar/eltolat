import type { LevelDef } from './core.ts';

// Hand-made levels. See parseLevel in core.ts for the map legend.
// Budgets come from the solver unless a level sets one.

export const LEVELS: LevelDef[] = [
  {
    name: 'First line',
    hint: 'Pick a track direction from the buttons, then tap tiles to lay track from one station to the other.',
    map: [
      '........',
      '.a......',
      '........',
      '........',
      '........',
      '........',
      '......A.',
      '........',
    ],
  },
  {
    name: 'Crossing',
    hint: 'Straight tracks can cross each other without joining.',
    map: [
      '........',
      '...A....',
      '........',
      '........',
      'b......b',
      '........',
      '...A....',
      '........',
    ],
  },
  {
    name: 'The river',
    hint: 'No bridges here. Trees cost extra to clear.',
    map: [
      '.a.~~..T',
      '...~~.TT',
      'T..~~..b',
      '........',
      '........',
      'B..~~...',
      'TT.~~..A',
      '...~~.TT',
    ],
  },
  {
    name: 'Corner cutting',
    hint: 'Trains cannot take 90° kinks: turn gently, 45° per piece.',
    map: [
      'HHHHHHHH',
      'H......H',
      'H.a..b.H',
      'H......H',
      'H......H',
      'H.B..A.H',
      'H......H',
      'HHHHHHHH',
    ],
  },
  {
    name: 'Side by side',
    hint: 'Two diagonal pieces on opposite corners can share a tile.',
    map: [
      '~~~.....',
      '~~~.A...',
      '~~~.....',
      'b.....~~',
      '~~...b~~',
      '~~.....~',
      '~~..a..~',
      '~~~~~~~~',
    ],
  },
  {
    name: 'Village',
    hint: 'Houses are in the way. Plan where the lines cross.',
    map: [
      '.c...T..',
      '..HH.T.A',
      '........',
      'b.......',
      '....HH.b',
      'a...HH..',
      '...T....',
      'TT...C..',
    ],
  },
  {
    name: 'Four lines',
    map: [
      '..A..B..',
      '........',
      'c......d',
      '...~~...',
      '...~~...',
      'd......c',
      '........',
      '..B..A..',
    ],
  },
  {
    name: 'Woods',
    map: [
      'TTTTTTTT',
      'Ta.TT.bT',
      'TT.TT..T',
      'T..HH.TT',
      'TT.HH..T',
      'T..TT.TT',
      'TB.TT.AT',
      'TTTTTTTT',
    ],
  },
];
