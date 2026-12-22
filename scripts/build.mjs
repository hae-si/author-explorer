import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { buildGraph } from './model.mjs';
import { encodeWikiGraph } from './wiki-wire.mjs';
import { dataPage, licensePage, validateGraph } from '../src/graph-format.js';

const root = new URL('../', import.meta.url);
const path = name => new URL(name, root);
const read = name => readFile(path(name), 'utf8');
const loadPackage = async name => JSON.parse(await read(`node_modules/${name}/package.json`));

export function escapeAttribute(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function wikiAssetBase(env = process.env) {
  const value = env?.AUTHOR_EXPLORER_WIKI_ASSET_BASE;
  return typeof value === 'string' ? value.trim() : '';
}

export function mountWikitext(assetBase = '') {
  const base = typeof assetBase === 'string' ? assetBase.trim() : '';
  const attribute = base ? ' data-asset-base="' + escapeAttribute(base) + '"' : '';
  return '<div id="author-explorer"' + attribute + '>正在加载梦2记作者关系图。若画布未出现，可查看[['
    + dataPage + '|当前快照]]与[[' + licensePage + '|署名和许可]]。</div>\n[[Category:作者关系图挂载]]\n';
}

export async function main() {
  const current = JSON.parse(await read('data/current.json'));
  const graph = validateGraph({ ...buildGraph(current), catalog: current.catalog });
  const wireGraph = encodeWikiGraph(graph);
  const uiSource = path('src/assets/ui/');
  let uiInfo;
  try {
    uiInfo = await stat(uiSource);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Missing src/assets/ui: copy the 51 menu theme folders from Yume 2kki Explorer ' +
        '(then run npm run themes:generate) before building');
    }
    throw error;
  }
  if (!uiInfo.isDirectory()) throw new Error('src/assets/ui must be a directory');
  const uiThemeDirectories = (await readdir(uiSource, { withFileTypes: true }))
    .filter(entry => entry.isDirectory());
  const uiThemes = uiThemeDirectories.length;
  const menuImages = Object.fromEntries(await Promise.all(uiThemeDirectories.map(async ({ name }) => [
    name, Object.fromEntries(await Promise.all(['containerbg.png', 'border.png', 'arrowup.png', 'arrowdown.png']
      .map(async file => [file, 'data:image/png;base64,' +
        (await readFile(path(`src/assets/ui/${name}/${file}`))).toString('base64') ])))
  ])));
  await mkdir(path('dist/'), { recursive: true });

  const shell = await read('src/shell.html');
  const bundle = wiki => build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ['src/entry.js'],
    outfile: 'explorer.js',
    bundle: true,
    format: 'iife',
    // ResourceLoader's minifier rejects syntax such as optional chaining in Gadget source.
    target: wiki ? 'es2017' : 'es2022',
    minify: true,
    metafile: true,
    write: false,
    define: { PILOT_DATA: JSON.stringify(wireGraph), PILOT_SHELL: JSON.stringify(shell),
      WIKI_BUILD: String(wiki), WIKI_MENU_IMAGES: JSON.stringify(wiki ? menuImages : null) }
  });

  const [standalone, wiki] = await Promise.all([bundle(false), bundle(true)]);
  const packages = new Set([...Object.keys(standalone.metafile.inputs), ...Object.keys(wiki.metafile.inputs)]
    .flatMap(input => {
      const locations = [...input.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//g)];
      return locations.at(-1)?.[1] ? [locations.at(-1)[1]] : [];
    }));
  const notices = await Promise.all([...packages].sort().map(async name => {
    const pkg = await loadPackage(name);
    let license;
    for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']) {
      license = await read(`node_modules/${name}/${file}`).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (license) break;
    }
    if (!license) {
      license = await read(`licenses/${name}@${pkg.version}.txt`);
    }
    return `${name} ${pkg.version} (${pkg.license})\n\n${license.trim()}`;
  }));
  await writeFile(path('dist/explorer.js'), standalone.outputFiles[0].contents);
  await writeFile(path('dist/graph.json'), JSON.stringify(graph, null, 2) + '\n');
  await cp(path('src/index.html'), path('dist/index.html'));
  await cp(path('src/style.css'), path('dist/style.css'));
  const assetPattern = /^assets\/(?:thumbs\/[\w-]+\.webp|[\w-]+\.(?:png|webp|jpe?g))$/i;
  const thumbnails = new Set([
    ...graph.nodes.flatMap(node => node.firstWorld?.image?.src ? [node.firstWorld.image.src] : []),
    ...(graph.catalog?.worlds ?? []).flatMap(world => world.image?.src ? [world.image.src] : [])
  ].filter(src => assetPattern.test(src)));
  for (const base of ['dist/', 'dist/wiki/']) {
    for (const src of thumbnails) {
      const destination = path(base + src);
      await mkdir(new URL('.', destination), { recursive: true });
      await cp(path('src/' + src), destination);
    }
  }
  for (const base of ['dist/assets/ui/', 'dist/wiki/assets/ui/']) {
    await mkdir(path(base), { recursive: true });
    await cp(uiSource, path(base), { recursive: true });
  }
  const upstream = 'Yume 2kki Explorer · Flashfyre · 0f6a2f9527218498d11fff36b1c181eabe014f5d\n'
    + 'https://github.com/Flashfyre/Yume-2kki-Explorer\n'
    + 'Touch handling reused; canvas label placement and control layout adapted.\n\n'
    + await read('licenses/yume-2kki-explorer.txt');
  notices.unshift(upstream.trim());
  notices.unshift('Author Explorer · hae-si\n'
    + 'Author chronicle, historical research and source annotations · U.U\n'
    + 'G3 changelog references point to the original publications. Full changelogs are kept in the local reference archive.');
  const themeNotice = 'Yume 2kki menu theme assets · game assets via Yume 2kki Explorer\n'
    + 'The 51 menu theme image sets under assets/ui/ are game assets from Yume 2kki, obtained through '
    + 'Flashfyre\'s Yume 2kki Explorer repository (https://github.com/Flashfyre/Yume-2kki-Explorer). '
    + 'The Explorer repository code is MIT-licensed; the bundled game assets are not covered by that licence. '
    + 'These images are used only for this project\'s interface theme picker; copyright and licensing follow the '
    + 'original game assets\' terms. They are not CC BY-NC-SA licensed.';
  const wikiNotice = 'Yume Wiki contributors · CC BY-NC-SA 4.0 (wiki text and structured fields)\n'
    + 'https://creativecommons.org/licenses/by-nc-sa/4.0/\n'
    + 'Selected wiki text and structured fields in graph.json, the full catalogue, and the evidence panels. '
    + 'The excerpts are shortened and wikitext markup has been removed. Their source pages and revisions appear in the evidence.\n'
    + 'World thumbnails are cached from Yume Wiki file thumbnails as 256x192 WebP. Copyright belongs to their original authors; '
    + 'the thumbnail licence is not the CC BY-NC-SA text licence. Each image stores credit, rights and a link to its file page.\n'
    + 'https://yume.wiki/YumeWiki:Copyrights';
  notices.unshift(themeNotice);
  notices.unshift(wikiNotice);
  const credits = notices.join('\n\n----------------\n\n') + '\n';
  await writeFile(path('dist/third-party.txt'), credits);

  await mkdir(path('dist/wiki/'), { recursive: true });
  await writeFile(path('dist/wiki/Gadget-author-explorer.js'), wiki.outputFiles[0].contents);
  await cp(path('src/style.css'), path('dist/wiki/Gadget-author-explorer.css'));
  await writeFile(path('dist/wiki/data.json'), JSON.stringify(wireGraph) + '\n');
  await cp(path('deploy/wiki-handoff.txt'), path('dist/wiki/README.txt'));
  await writeFile(path('dist/wiki/gadget-label.wikitext'), '在图谱专页显示梦2记作者关系图。\n');
  await writeFile(path('dist/wiki/licenses.wikitext'), '<pre>\n' + credits.replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>\n');
  await writeFile(path('dist/wiki/gadget-definition.wikitext'),
    '* author-explorer[default|actions=view|categories=作者关系图挂载|dependencies=mediawiki.util]|author-explorer.js|author-explorer.css\n');
  await writeFile(path('dist/wiki/mount.wikitext'), mountWikitext(wikiAssetBase()));
  console.log(`Built ${graph.manifest.version}: ${graph.nodes.length} authors, ${graph.links.length} edges, ` +
    `${thumbnails.size} local thumbnails, ${uiThemes} menu theme folders`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
