/**
 * Packs the embed build (dist-embed/build/: `vite build --mode embed`, see `npm run build:embed`) as the embeddable
 * diagram editor of a host page such as ReqManTool (docs/architecture/embed.md). The embed build has the text files
 * of public/ (stencil sets, libraries, templates) in its JS chunks (src/core/public-text.ts: it never fetches), so the
 * package leaves those files out.
 *
 * Output (dist-embed/, not committed):
 * - railway-drawer-embed/: the static editor, opened as `index.html?embed=1&proto=json…` from any base path
 *   (relative URLs). Without source maps and the web-host files (_headers, .htaccess, .assetsignore).
 *   Plus embed.json (name, version, build, the protocol), LICENSE, NOTICE, THIRD-PARTY-LICENSES.txt (every
 *   production dependency with its licence text) and licenses/ (draw.io stencils, ERTMS library, vendors).
 * - railway-drawer-embed-<version>.zip: the same files at the zip's root (deflated), the way ReqManTool
 *   serves its editor from a zip (drawio.zip).
 *
 * Usage: node scripts/embed/package.ts [--force]   (after the embed build; Node >= 22.18 strips TypeScript types)
 * An existing zip of the same version is kept (hosts pin its hash) unless --force; older versions' zips stay.
 */
import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist-embed', 'build');
const OUT = path.join(ROOT, 'dist-embed');
const NAME = 'railway-drawer-embed';
const PACKAGE_DIR = path.join(OUT, NAME);

/** Files of dist/ that only a web host uses, or that are not shipped (source maps). */
const DROPPED = /(^|\/)(_headers|_redirects|\.htaccess|\.assetsignore)$|\.map$/;
/** public/ text files the embed build bundles (src/core/public-text.ts BUNDLED): never requested, so not shipped. */
const BUNDLED = /^(stencils\/.*\.xml|libraries\/[^/]*\.xml|templates\/.*\.(json|drawio|xml))$/;

interface ProdPackage {
  name: string;
  version: string;
  license?: string;
  path: string;
  homepage?: string;
  repository?: string | { url?: string };
}

function files(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function copy(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/** The production dependencies (npm query .prod: the whole tree), without this package itself. */
function prodPackages(): ProdPackage[] {
  const json = execFileSync('npm', ['query', '.prod'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { name: string };
  const seen = new Set<string>();
  return (JSON.parse(json) as ProdPackage[])
    .filter((p) => p.name !== own.name && !p.name.startsWith('@types/'))
    .filter((p) => {
      const key = `${p.name}@${p.version}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The licence texts a package ships (LICENSE*, LICENCE*, COPYING*, NOTICE*, FEEL-FREE*). */
function licenceTexts(dir: string): Array<{ file: string; text: string }> {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|notice|feel-free)/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .sort()
    .map((file) => ({ file, text: fs.readFileSync(path.join(dir, file), 'utf8').trim() }));
}

function thirdPartyLicences(): string {
  const parts = [
    'Railway Drawer (embeddable editor): third-party software in this package',
    '',
    'Every production dependency of railway-drawer (npm, the whole tree) with its licence. The bundled',
    'JavaScript contains the code of these packages; the fonts, stencils, palettes and libraries under',
    'stencils/, img/, libraries/ and templates/ are covered in NOTICE and licenses/.',
    '',
  ];
  for (const p of prodPackages()) {
    const repo = typeof p.repository === 'string' ? p.repository : p.repository?.url;
    parts.push('='.repeat(100), `${p.name} ${p.version}`, `License: ${p.license ?? 'see the text below'}`);
    if (p.homepage || repo) parts.push(`Source: ${p.homepage ?? repo}`);
    const texts = licenceTexts(path.resolve(ROOT, p.path));
    if (texts.length === 0) parts.push('', `(no licence file in the package: ${p.license ?? 'unknown'})`);
    for (const t of texts) parts.push('', `--- ${t.file} ---`, t.text);
    parts.push('');
  }
  return parts.join('\n');
}

function buildId(): string {
  try {
    // `-dirty`: packed from uncommitted changes, so the commit alone does not reproduce it
    return execSync('git describe --always --dirty --abbrev=7 --exclude=*', { cwd: ROOT }).toString().trim();
  } catch {
    return 'dev';
  }
}

// ------------------------------------------------------------------ zip (deflate, no dependencies)

function dosTime(date: Date): { time: number; day: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function writeZip(zipPath: string, dir: string): number {
  const names = files(dir);
  if (names.length > 0xffff) throw new Error(`too many files for a zip without zip64: ${names.length}`);
  const { time, day } = dosTime(new Date());
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const data = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    const crc = zlib.crc32(data);
    const nameBytes = Buffer.from(name, 'utf8');
    if (offset > 0xffffffff || body.length > 0xffffffff) throw new Error('zip larger than 4 GB');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(day, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  const fd = fs.openSync(zipPath, 'w');
  for (const b of [...locals, ...central, end]) fs.writeSync(fd, b);
  fs.closeSync(fd);
  return names.length;
}

// ------------------------------------------------------------------ main

function main(): void {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('dist-embed/build/index.html is missing: run `npm run build:embed`.');
    process.exit(1);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string; license?: string };
  // embed.json states package.json's licence: it must be the one LICENSE carries (hosts list it, e.g. ReqManTool)
  const licenseText = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  if (!pkg.license || !licenseText.trimStart().startsWith(`${pkg.license} License`)) {
    console.error(`package.json "license" (${pkg.license ?? 'none'}) does not match LICENSE ("${licenseText.trimStart().split('\n')[0]}").`);
    process.exit(1);
  }
  // A host pins the released zip by its hash (ReqManTool view/bundled-licences.json): a rebuilt zip of the same version
  // differs (builtAt), so it is never replaced silently. Bump the version, or pass --force for a local throwaway build.
  const zipPath = path.join(OUT, `${NAME}-${pkg.version}.zip`);
  if (fs.existsSync(zipPath) && !process.argv.includes('--force')) {
    console.error(`${path.relative(ROOT, zipPath)} exists (a host may pin its hash): bump the version or pass --force.`);
    process.exit(1);
  }
  fs.rmSync(PACKAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(PACKAGE_DIR, { recursive: true });

  for (const name of files(DIST)) if (!DROPPED.test(name) && !BUNDLED.test(name)) copy(path.join(DIST, name), path.join(PACKAGE_DIR, name));

  copy(path.join(ROOT, 'LICENSE'), path.join(PACKAGE_DIR, 'LICENSE'));
  copy(path.join(ROOT, 'NOTICE'), path.join(PACKAGE_DIR, 'NOTICE'));
  const licenses: Array<[string, string]> = [
    ['third_party/drawio/LICENSE', 'licenses/drawio/LICENSE'],
    ['third_party/drawio/README.md', 'licenses/drawio/README.md'],
    ['public/stencils/LICENSE', 'licenses/stencils/LICENSE'],
    ['public/libraries/ERTMS-LICENSE.txt', 'licenses/ertms-library/LICENSE.txt'],
  ];
  for (const [from, to] of licenses) if (fs.existsSync(path.join(ROOT, from))) copy(path.join(ROOT, from), path.join(PACKAGE_DIR, to));
  for (const f of fs.readdirSync(path.join(ROOT, 'third_party/drawio-libraries'))) {
    copy(path.join(ROOT, 'third_party/drawio-libraries', f), path.join(PACKAGE_DIR, 'licenses/drawio-libraries', f));
  }
  fs.writeFileSync(path.join(PACKAGE_DIR, 'THIRD-PARTY-LICENSES.txt'), thirdPartyLicences() + '\n');

  const manifest = {
    name: NAME,
    title: 'Railway Drawer (embeddable diagram editor)',
    version: pkg.version,
    build: buildId(),
    builtAt: new Date().toISOString(),
    license: pkg.license ?? null,
    entry: 'index.html',
    query: 'embed=1&proto=json',
    protocol: "draw.io embed mode, JSON protocol (postMessage to window.parent, target origin '*')",
    events: ['init', 'load', 'save', 'export', 'exit', 'ai-request', 'ai-cancel'],
    actions: ['load', 'export', 'status', 'ai-config', 'ai-response'],
    ai: 'through the host only (ai-config / ai-request / ai-response / ai-cancel; docs/architecture/embed.md); no key, no network request',
    exportFormats: ['xmlpng', 'png'],
    frameSandbox: 'allow-scripts allow-downloads',
    requires: 'Access-Control-Allow-Origin on every file (the sandboxed frame has an opaque origin)',
  };
  fs.writeFileSync(path.join(PACKAGE_DIR, 'embed.json'), JSON.stringify(manifest, null, 2) + '\n');

  const count = writeZip(zipPath, PACKAGE_DIR);
  const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const size = files(PACKAGE_DIR).reduce((n, f) => n + fs.statSync(path.join(PACKAGE_DIR, f)).size, 0);
  console.log(`${path.relative(ROOT, PACKAGE_DIR)}/: ${count} files, ${mb(size)}`);
  console.log(`${path.relative(ROOT, zipPath)}: ${mb(fs.statSync(zipPath).size)} (build ${manifest.build}, version ${pkg.version})`);
}

main();
