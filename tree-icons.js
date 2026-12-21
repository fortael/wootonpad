// The glyph a working tree can be given, to be found by eye in the lists.
//
// The names are Lucide's, baked into src/vue/lucide-icons.js by
// scripts/generate-lucide-module.js, which reads them from here. Shared by main,
// which keeps the choice with the tree, and the renderer, which draws it.

/** In rows of seven, as the picker lays them out. No brands. */
const TREE_ICONS = [
  'tree-pine', 'tree-deciduous', 'tree-palm', 'trees', 'shrub', 'sprout', 'leaf',
  'flower-2', 'clover', 'git-branch', 'folder', 'package', 'layers', 'puzzle',
  'code', 'terminal', 'database', 'server', 'globe', 'cloud', 'smartphone',
  'bug', 'wrench', 'hammer', 'flask-conical', 'shield', 'lock', 'gauge',
  'rocket', 'zap', 'flame', 'sparkles', 'lightbulb', 'star', 'flag',
  'palette', 'image', 'search', 'credit-card', 'shopping-cart', 'truck', 'mail',
];

/** Drawn by `.sbx-glyph--<name>` in css/tree-glyph.css; none is the list's own grey. */
const TREE_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink'];

/**
 * What a tree's file says: an icon, a color, both or neither, as words. Any
 * other word — written by hand, or by a later version — is passed over.
 */
function parseGlyph(text) {
  const words = String(text || '').split(/\s+/);
  return {
    icon: words.find(w => TREE_ICONS.includes(w)) || '',
    color: words.find(w => TREE_COLORS.includes(w)) || '',
  };
}

module.exports = { TREE_ICONS, TREE_COLORS, parseGlyph };
