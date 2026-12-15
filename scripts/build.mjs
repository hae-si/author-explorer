import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { buildGraph } from './model.mjs';
import { encodeWikiGraph } from './wiki-wire.mjs';
import { dataPage, licensePage, validateGraph } from '../src/graph-format.js';

const root = new URL('../', import.meta.url);
const path = name => new URL(name, root);
const read = name => readFile(path(name), 'utf8');
const loadPackage = async name => JSON.parse(await read(`node_modules/${name}/package.json`));
const current = JSON.parse(await read('data/current.json'));
const graph = validateGraph({ ...buildGraph(current), catalog: current.catalog });
const wireGraph = encodeWikiGraph(graph);
await mkdir(path('dist/'), { recursive: true });

const shell = await read('src/shell.html');
const bundle = wiki => build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/entry.js'],
  outfile: 'explorer.js',
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  metafile: true,
  write: false,
  define: { PILOT_DATA: JSON.stringify(wireGraph), PILOT_SHELL: JSON.stringify(shell), WIKI_BUILD: String(wiki) }
});

const [standalone, wiki] = await Promise.all([bundle(false), bundle(true)]);
const packages = new Set([...Object.keys(standalone.metafile.inputs), ...Object.keys(wiki.metafile.inputs)].flatMap(input => {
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
const thumbnails = new Set(graph.nodes.flatMap(node => {
  const src = node.firstWorld?.image?.src;
  return src?.startsWith('assets/') ? [src] : [];
}));
for (const src of thumbnails) {
  const destination = path('dist/' + src);
  await mkdir(new URL('.', destination), { recursive: true });
  await cp(path('src/' + src), destination);
}
const upstream = 'Yume 2kki Explorer · Flashfyre · 0f6a2f9527218498d11fff36b1c181eabe014f5d\n'
  + 'https://github.com/Flashfyre/Yume-2kki-Explorer\n'
  + 'Touch handling reused; canvas label placement and control layout adapted.\n\n'
  + await read('licenses/yume-2kki-explorer.txt');
notices.unshift(upstream.trim());
const wikiNotice = 'Yume Wiki contributors · CC BY-NC-SA 4.0\n'
  + 'https://creativecommons.org/licenses/by-nc-sa/4.0/\n'
  + 'Selected wiki text and structured fields in graph.json, the full catalogue, and the evidence panels. '
  + 'The excerpts are shortened and wikitext markup has been removed. Their source pages and revisions appear in the evidence.\n'
  + 'https://yume.wiki/YumeWiki:Copyrights';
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
await writeFile(path('dist/wiki/mount.wikitext'),
  '<div id="author-explorer">正在加载梦2记作者关系图。若画布未出现，可查看[[' + dataPage + '|当前快照]]与[['
  + licensePage + '|署名和许可]]。</div>\n[[Category:作者关系图挂载]]\n');
console.log(`Built ${graph.manifest.version}: ${graph.nodes.length} authors, ${graph.links.length} edges`);
