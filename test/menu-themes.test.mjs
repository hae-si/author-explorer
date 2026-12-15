import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  chooseAltFontStyle, computeAltBg, defaultFontStyle as generatorDefaultFontStyle,
  defaultMenuTheme as generatorDefaultMenuTheme, excludedThemes, fontImageNames,
  generateMenuThemes, readTheme, renderMenuThemesModule, themeDefinitions, themeImageNames
} from '../scripts/generate-menu-themes.mjs';
import {
  defaultFontStyle, defaultMenuTheme, menuThemes
} from '../src/menu-themes.js';

const assetsDirectory = new URL('../src/assets/ui/', import.meta.url);
const assetsPath = fileURLToPath(assetsDirectory);

test('menuThemes contains 51 complete themes in the ui-zh order', () => {
  assert.equal(menuThemes.length, 51);
  assert.equal(defaultMenuTheme, 'Default_Custom');
  assert.equal(defaultFontStyle, 0);
  assert.equal(generatorDefaultMenuTheme, 'Default_Custom');
  assert.equal(generatorDefaultFontStyle, 0);
  assert.equal(menuThemes[0].id, 'Default_Custom');
  assert.equal(menuThemes[0].label, '默认（自定义）');
  assert.equal(menuThemes.at(-1).id, 'Yume_Nikki');
  assert.equal(menuThemes.at(-1).label, '梦日记');
  assert.equal(themeDefinitions.length, 51);
  assert.deepEqual(themeDefinitions.map(theme => theme.id), menuThemes.map(theme => theme.id));

  const ids = new Set();
  for (const theme of menuThemes) {
    assert.ok(typeof theme.id === 'string' && theme.id && !ids.has(theme.id), 'duplicate id: ' + theme.id);
    ids.add(theme.id);
    assert.ok(!excludedThemes.has(theme.id), 'excluded theme present: ' + theme.id);
    assert.ok(typeof theme.label === 'string' && theme.label.trim(), 'empty label: ' + theme.id);
    for (const key of ['baseBg', 'altBg', 'shadow']) {
      assert.ok(Array.isArray(theme[key]) && theme[key].length === 3, theme.id + ' ' + key);
      assert.ok(theme[key].every(value => Number.isInteger(value) && value >= 0 && value <= 255),
        theme.id + ' ' + key + ' out of range');
    }
    assert.deepEqual(theme.altBg, theme.baseBg.map(value => Math.min(value + 48, 255)), theme.id);
    assert.ok(Array.isArray(theme.fonts) && theme.fonts.length === 7, theme.id + ' fonts');
    for (const font of theme.fonts) {
      for (const key of ['base', 'alt']) {
        assert.ok(Array.isArray(font[key]) && font[key].length === 3, theme.id + ' font ' + key);
        assert.ok(font[key].every(value => Number.isInteger(value) && value >= 0 && value <= 255),
          theme.id + ' font ' + key + ' out of range');
      }
    }
  }
  assert.equal(ids.size, 51);
});

test('Default_Custom matches the Explorer pixel rules', () => {
  const theme = menuThemes[0];
  // containerbg.png samples (43,21,26), (43,21,26), (60,32,35) average to [49,25,29].
  assert.deepEqual(theme.baseBg, [49, 25, 29]);
  assert.deepEqual(theme.altBg, [97, 73, 77]);
  assert.deepEqual(theme.shadow, [0, 0, 0]);
  assert.deepEqual(theme.fonts[0], { base: [215, 215, 215], alt: [215, 171, 171] });
  assert.deepEqual(theme.fonts[1], { base: [215, 171, 171], alt: [215, 215, 215] });
  assert.deepEqual(theme.fonts[2], { base: [165, 171, 199], alt: [215, 171, 171] });
  assert.deepEqual(theme.fonts[6], { base: [255, 0, 0], alt: [215, 171, 171] });
  assert.deepEqual(computeAltBg([250, 207, 255]), [255, 255, 255]);
  assert.deepEqual(computeAltBg([0, 1, 2]), [48, 49, 50]);
});

test('alternate font styles follow the Explorer alt-style and fallback rules', () => {
  const distinct = [[1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4], [5, 5, 5], [6, 6, 6], [7, 7, 7]];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(style => chooseAltFontStyle(style, distinct)),
    [1, 0, 1, 1, 1, 1, 1]);

  // Style 0's preferred alternate is style 1; when that row-8 colour equals its own base,
  // Explorer falls back to style 3. Style 1's preferred alternate is style 0, then also style 3.
  const same01 = [[9, 9, 9], [9, 9, 9], [3, 3, 3], [4, 4, 4], [5, 5, 5], [6, 6, 6], [7, 7, 7]];
  assert.equal(chooseAltFontStyle(0, same01), 3);
  assert.equal(chooseAltFontStyle(1, same01), 3);

  // Style 3's preferred alternate is style 1; when equal, Explorer falls back to style 2.
  const same13 = [[1, 1, 1], [9, 9, 9], [2, 2, 2], [9, 9, 9], [5, 5, 5], [6, 6, 6], [7, 7, 7]];
  assert.equal(chooseAltFontStyle(3, same13), 2);
  assert.equal(chooseAltFontStyle(2, same13), 1);
});

test('menuThemes corresponds one-to-one with the theme folders under src/assets/ui', async () => {
  const entries = await readdir(assetsDirectory, { withFileTypes: true });
  const directories = entries
    .filter(entry => entry.isDirectory() && !excludedThemes.has(entry.name))
    .map(entry => entry.name)
    .sort();
  assert.equal(directories.length, 51);
  assert.deepEqual(directories, menuThemes.map(theme => theme.id).sort());
  for (const id of directories) {
    const files = await readdir(new URL(id + '/', assetsDirectory));
    assert.deepEqual(themeImageNames.filter(name => !files.includes(name)), [], id + ' missing images');
    assert.deepEqual(fontImageNames.filter(name => !files.includes(name)), [], id + ' missing fonts');
  }
});

test('Default_Custom colours are recomputed from its PNGs', async () => {
  const computed = await readTheme(assetsPath, { id: 'Default_Custom', label: menuThemes[0].label });
  assert.deepEqual(computed, menuThemes[0]);
});

test('src/menu-themes.js matches a fresh generation from src/assets/ui', async () => {
  const source = await readFile(new URL('../src/menu-themes.js', import.meta.url), 'utf8');
  const definitions = menuThemes.map(({ id, label }) => ({ id, label }));
  const generated = await generateMenuThemes({ assetsDir: assetsPath, definitions });
  assert.equal(renderMenuThemesModule(generated), source);
  assert.match(source, /Yume 2kki Explorer/);
  assert.match(source, /not CC BY-NC-SA licensed/);
});
