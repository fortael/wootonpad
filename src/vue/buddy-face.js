// buddy-face.js — Buddy's face in one colour, for the background of its cards.
//
// The classic mascot's head (MAP in PixelBuddy.vue), pixel for pixel: antenna,
// shell, two tall eyes and the smile. The screen is left empty, so the face is
// drawn by the card showing through. Always this robot, whichever design is
// picked in Settings: it is Buddy's sign, not its portrait.

const FACE = [
  '.....##.....',
  '.##########.',
  '############',
  '##........##',
  '##.#....#.##',
  '##.#....#.##',
  '##........##',
  '##..#..#..##',
  '##...##...##',
  '############',
  '.##########.',
];

/** Each run of pixels as a box of one path, so no seams show between them. */
export const BUDDY_FACE = {
  viewBox: `0 0 ${FACE[0].length} ${FACE.length}`,
  path: FACE.flatMap((row, y) => [...row.matchAll(/#+/g)]
    .map(run => `M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`)).join(''),
};
