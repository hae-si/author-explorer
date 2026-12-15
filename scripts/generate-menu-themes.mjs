import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

export const defaultMenuTheme = 'Default_Custom';
export const defaultFontStyle = 0;

// Theme ids, Chinese labels and order follow Explorer's public_lang_ui-zh.json
// (settings.uiTheme.values), excluding the two themes that are not offered here.
export const excludedThemes = new Set(['Industrial_Maze', 'Monochrome_GB_World_2']);

export const themeDefinitions = [
  { id: 'Default_Custom', label: '默认（自定义）' },
  { id: 'Default', label: '默认' },
  { id: 'Default_2', label: '默认２' },
  { id: 'Default_3', label: '默认３' },
  { id: 'Default_4', label: '默认４' },
  { id: 'Default_5', label: '默认５' },
  { id: 'Developer_Room', label: '开发者房间' },
  { id: 'Glitch_Ending', label: '错误结局' },
  { id: 'Glitch_Ending_2', label: '错误结局２' },
  { id: 'Black_Building', label: '暗黑大楼' },
  { id: 'Cog_Maze', label: '齿轮迷宫' },
  { id: 'Square_Square_World', label: '立方体通路' },
  { id: 'Verdant_Promenade', label: '森林公园' },
  { id: 'Urotsukis_Dream_Apartments', label: '伪现实部屋' },
  { id: 'Sofa_Room', label: '沙发部屋' },
  { id: 'Depths', label: '深渊之下' },
  { id: 'Depths_2', label: '深渊之下２' },
  { id: 'Guts_World', label: '混凝土世界' },
  { id: 'Maple_Shrine', label: '枫树神社' },
  { id: 'Pencil_World', label: '铅笔画世界' },
  { id: 'Chocolate_World', label: '巧克力通路' },
  { id: 'Blue_Cactus_Islands', label: '蓝色仙人掌之岛' },
  { id: 'Stone_Towers', label: '地底通路' },
  { id: 'Constellation_World', label: '星座世界' },
  { id: 'Blob_Desert', label: '斑点荒漠' },
  { id: 'Cipher_Keyboard', label: '板凳之馆' },
  { id: 'Viridian_Wetlands', label: '深翠绿湿地' },
  { id: 'Polluted_Swamp', label: '腐化之地' },
  { id: 'Snowy_Village', label: '冬之村庄' },
  { id: 'Decrepit_Dwellings', label: '集体宿舍' },
  { id: 'Verdant_Promenade_2', label: '森林公园２' },
  { id: 'Black_Ink_World', label: '浓墨世界' },
  { id: 'Forgotten_Megalopolis', label: '遗忘之城' },
  { id: 'Tomb_of_Velleities', label: '维利提斯之墓' },
  { id: 'Visine_Spacecraft', label: '不明飞行物' },
  { id: 'Data_Stream', label: '数据流通路' },
  { id: 'Lavender_Waters', label: '薰衣草之湖' },
  { id: 'Originator_Garden', label: '始祖庭' },
  { id: 'Fluorescent_Halls', label: '繁华道' },
  { id: 'City_of_Liars', label: '谎言之都' },
  { id: 'Misc', label: '杂项主题' },
  { id: 'Monochrome_GB_World', label: '黑白游戏机世界' },
  { id: 'Smiley_Signs_World', label: '微笑标志世界' },
  { id: 'Lovesick_World', label: '相思之恋' },
  { id: 'Corrupted_Love_World', label: '恋之楔' },
  { id: 'Pastel_Chalk_World', label: '星空之村落' },
  { id: 'Luminous_Lake', label: '暮色之水镜' },
  { id: 'Saturated_Eyeball_Zone', label: '彩爱蝶' },
  { id: 'NES_Glitch_Tunnel', label: 'NES隧道' },
  { id: 'Shop_Ruins', label: '废墟商店' },
  { id: 'Yume_Nikki', label: '梦日记' }
];

export const fontImageNames = ['font1.png', 'font2.png', 'font3.png', 'font4.png', 'font5.png', 'font6.png', 'font7.png'];
export const themeImageNames = ['containerbg.png', 'border.png', 'arrowup.png', 'arrowdown.png', ...fontImageNames,
  'fontshadow.png'];

const root = new URL('../', import.meta.url);
const defaultAssetsDirectory = fileURLToPath(new URL('src/assets/ui/', root));
const defaultOutput = fileURLToPath(new URL('src/menu-themes.js', root));

const sameRgb = (left, right) => left[0] === right[0] && left[1] === right[1] && left[2] === right[2];

// Reads a PNG as sRGB bytes. Palette PNGs are expanded to RGB(A) by sharp; the first three channels
// are used, so an optional alpha channel is ignored.
export async function readPng(file, sharpImpl = sharp) {
  const { data, info } = await sharpImpl(file).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 && info.channels !== 4) {
    throw new Error(`Unsupported channel count ${info.channels} in ${file}`);
  }
  return { width: info.width, height: info.height, channels: info.channels, data };
}

export function readPixel(image, x, y) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
    throw new Error(`Pixel (${x}, ${y}) is outside ${image.width}x${image.height}`);
  }
  const offset = (y * image.width + x) * image.channels;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

// Explorer's getBaseBgColor averages containerbg.png at (0,0), (4,4) and (8,8).
export function computeBaseBg(container) {
  const samples = [[0, 0], [4, 4], [8, 8]].map(([x, y]) => readPixel(container, x, y));
  return [0, 1, 2].map(channel =>
    Math.round((samples[0][channel] + samples[1][channel] + samples[2][channel]) / 3));
}

export function computeAltBg(baseBg) {
  return baseBg.map(value => Math.min(value + 48, 255));
}

// Explorer's getFontShadow reads fontshadow.png at (0, 8).
export function computeShadow(fontshadow) {
  return readPixel(fontshadow, 0, 8);
}

// Explorer's getFontColors reads the x=0 column (16 pixels) of a font PNG; row 8 is the base colour.
export function fontColumn(font) {
  if (font.height < 16) throw new Error(`Font image is too short: ${font.height}px`);
  const colors = [];
  for (let y = 0; y < 16; y++) colors.push(readPixel(font, 0, y));
  return colors;
}

// Explorer's ".js--font-style" change handler: prefer style 1 (or 0 when the current style is 1);
// when its row-8 colour equals the current base colour, fall back to style 3 (or 2 for style 3).
export function chooseAltFontStyle(style, bases) {
  const altStyle = style !== 1 ? 1 : 0;
  if (!sameRgb(bases[altStyle], bases[style])) return altStyle;
  return style !== 3 ? 3 : 2;
}

export function computeFonts(columns) {
  if (columns.length !== fontImageNames.length) {
    throw new Error(`Expected ${fontImageNames.length} font images, received ${columns.length}`);
  }
  const bases = columns.map(colors => colors[8]);
  return columns.map((colors, style) => {
    const altStyle = chooseAltFontStyle(style, bases);
    return { base: [...bases[style]], alt: [...bases[altStyle]] };
  });
}

export function computeTheme({ id, label, containerbg, fontshadow, fonts }) {
  if (!id || typeof label !== 'string' || !label.trim()) throw new Error('Invalid menu theme identity');
  if (!Array.isArray(fonts) || fonts.length !== fontImageNames.length) {
    throw new Error(`Menu theme ${id} must have ${fontImageNames.length} font images`);
  }
  const baseBg = computeBaseBg(containerbg);
  const altBg = computeAltBg(baseBg);
  const shadow = computeShadow(fontshadow);
  return { id, label, baseBg, altBg, shadow, fonts: computeFonts(fonts.map(fontColumn)) };
}

export async function readTheme(assetsDir, definition, { sharpImpl = sharp } = {}) {
  const directory = resolve(assetsDir, definition.id);
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') throw new Error(`Missing menu theme directory: ${directory}`);
    throw error;
  });
  const missing = themeImageNames.filter(name => !files.includes(name));
  if (missing.length) {
    throw new Error(`Menu theme ${definition.id} is missing: ${missing.join(', ')}`);
  }
  const [containerbg, fontshadow, ...fonts] = await Promise.all([
    readPng(resolve(directory, 'containerbg.png'), sharpImpl),
    readPng(resolve(directory, 'fontshadow.png'), sharpImpl),
    ...fontImageNames.map(name => readPng(resolve(directory, name), sharpImpl))
  ]);
  return computeTheme({ id: definition.id, label: definition.label, containerbg, fontshadow, fonts });
}

// The embedded definitions above are the checked-in copy of Explorer's ui-zh order. Pass --lang
// to re-read a language file when the theme list changes upstream; normal generation needs no
// external checkout.
export async function loadThemeDefinitions(langFile) {
  if (!langFile) return themeDefinitions;
  const source = langFile;
  let parsed;
  try {
    parsed = JSON.parse(await readFile(source, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to read menu theme labels from ${source}: ${error.message}`);
  }
  const values = parsed?.settings?.uiTheme?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error(`Missing settings.uiTheme.values in ${source}`);
  }
  const definitions = Object.entries(values)
    .filter(([id]) => !excludedThemes.has(id))
    .map(([id, label]) => ({ id, label: String(label).trim() }));
  if (definitions.some(definition => !definition.id || !definition.label)) {
    throw new Error(`Empty menu theme id or label in ${source}`);
  }
  if (!definitions.length) throw new Error(`No menu themes found in ${source}`);
  return definitions;
}

export async function generateMenuThemes({
  assetsDir = defaultAssetsDirectory, definitions = themeDefinitions, sharpImpl = sharp, log
} = {}) {
  const entries = await readdir(assetsDir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') {
      throw new Error(`Menu theme assets directory is missing: ${assetsDir}. ` +
        'Copy the 51 theme folders from Yume 2kki Explorer to src/assets/ui/ first.');
    }
    throw error;
  });
  const available = entries
    .filter(entry => entry.isDirectory() && !excludedThemes.has(entry.name))
    .map(entry => entry.name)
    .sort();
  const expectedIds = definitions.map(definition => definition.id);
  if (new Set(expectedIds).size !== expectedIds.length) throw new Error('Duplicate menu theme id in definitions');
  const expected = [...expectedIds].sort();
  const missing = expected.filter(id => !available.includes(id));
  const unexpected = available.filter(id => !expected.includes(id));
  if (missing.length || unexpected.length) {
    throw new Error('Menu theme directories do not match the menu theme list: missing [' +
      missing.join(', ') + '], unexpected [' + unexpected.join(', ') + ']');
  }
  const themes = [];
  for (const [index, definition] of definitions.entries()) {
    themes.push(await readTheme(assetsDir, definition, { sharpImpl }));
    if (log && ((index + 1) % 10 === 0 || index + 1 === definitions.length)) {
      log(`Menu themes processed: ${index + 1}/${definitions.length}`);
    }
  }
  return themes;
}

const quote = value => "'" + String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
const rgb = value => '[' + value.join(', ') + ']';

// Stable, readable output: one block per theme and one line per font style so regenerating the
// file produces small, reviewable diffs.
export function renderMenuThemesModule(themes) {
  const lines = [
    '// Generated by scripts/generate-menu-themes.mjs from src/assets/ui/ — do not edit by hand.',
    '// Menu theme images are game assets from Yume 2kki, obtained through Flashfyre\'s Yume 2kki Explorer',
    '// repository (MIT-licensed code; the bundled game art is not covered by that licence).',
    '// They are used only for this project\'s interface theme picker; copyright and licensing follow',
    '// the original game assets\' terms. They are not CC BY-NC-SA licensed.',
    '',
    `export const defaultMenuTheme = ${quote(defaultMenuTheme)};`,
    `export const defaultFontStyle = ${defaultFontStyle};`,
    '',
    'export const menuThemes = ['
  ];
  themes.forEach((theme, index) => {
    lines.push('  {');
    lines.push(`    id: ${quote(theme.id)},`);
    lines.push(`    label: ${quote(theme.label)},`);
    lines.push(`    baseBg: ${rgb(theme.baseBg)},`);
    lines.push(`    altBg: ${rgb(theme.altBg)},`);
    lines.push(`    shadow: ${rgb(theme.shadow)},`);
    lines.push('    fonts: [');
    for (const font of theme.fonts) {
      lines.push(`      { base: ${rgb(font.base)}, alt: ${rgb(font.alt)} },`);
    }
    lines.push('    ]');
    lines.push('  }' + (index < themes.length - 1 ? ',' : ''));
  });
  lines.push('];', '');
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--assets' || arg === '--out' || arg === '--lang') {
      const value = argv[++index];
      if (!value) throw new Error('Missing value for ' + arg);
      options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return options;
}

const usage = 'Usage: node scripts/generate-menu-themes.mjs [--assets DIR] [--out FILE] [--lang FILE]';

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  const definitions = await loadThemeDefinitions(options.lang ? resolve(options.lang) : undefined);
  const assetsDir = resolve(options.assets ?? defaultAssetsDirectory);
  const output = resolve(options.out ?? defaultOutput);
  const themes = await generateMenuThemes({
    assetsDir, definitions, log: message => console.log(message)
  });
  await writeFile(output, renderMenuThemesModule(themes));
  console.log(`Menu themes: ${themes.length} themes -> ${output}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
