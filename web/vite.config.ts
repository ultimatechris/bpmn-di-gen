import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const webDir = fileURLToPath(new URL('.', import.meta.url));
const repoDir = resolve(webDir, '..');
const rootPkg = JSON.parse(readFileSync(resolve(repoDir, 'package.json'), 'utf8')) as {
  version?: string;
  dependencies?: Record<string, string>;
};

function collectThirdPartyLicenses(): string {
  const seeds = [...Object.keys(rootPkg.dependencies ?? {}), 'bpmn-js'];
  const seen = new Set<string>();
  const queue = [...seeds];
  const entries: Array<{
    name: string;
    version: string;
    license: string;
    author: string;
    url: string;
    text: string | null;
  }> = [];

  while (queue.length > 0) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);

    const pkgDir = resolve(repoDir, 'node_modules', name);
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) continue;

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      version?: string;
      license?: string | { type?: string };
      author?: string | { name?: string };
      homepage?: string;
      repository?: string | { url?: string };
      dependencies?: Record<string, string>;
    };

    const licenseFile = readdirSync(pkgDir).find((file) => /^licen[cs]e(\.(txt|md))?$/i.test(file));
    const text = licenseFile ? readFileSync(join(pkgDir, licenseFile), 'utf8').trim() : null;
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'Unknown';
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name ?? '';
    const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? '';
    const url = pkg.homepage || repoUrl.replace(/^git\+/, '').replace(/\.git$/, '');

    entries.push({
      name,
      version: pkg.version ?? '',
      license,
      author,
      url,
      text,
    });

    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      queue.push(dep);
    }
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  const sections: string[] = [
    'THIRD-PARTY LICENSES',
    '',
    'This web build of bpmn-di-gen bundles the following open-source packages and fonts.',
  ];

  for (const entry of entries) {
    const header = [
      '========================================================================',
      `${entry.name}@${entry.version}`,
      `License: ${entry.license}`,
      ...(entry.author ? [`Author: ${entry.author}`] : []),
      ...(entry.url ? [`URL: ${entry.url}`] : []),
      '------------------------------------------------------------------------',
    ];
    sections.push('', ...header);
    if (entry.text) {
      sections.push(entry.text);
    } else {
      sections.push(`Licensed under ${entry.license}. See package repository for full license text.`);
    }
  }

  const fontLicenses: Array<[string, string]> = [
    ['Geist (font)', resolve(webDir, 'src/fonts/geist-OFL.txt')],
    ['Geist Mono (font)', resolve(webDir, 'src/fonts/geist-mono-OFL.txt')],
  ];
  for (const [label, filePath] of fontLicenses) {
    if (!existsSync(filePath)) continue;
    sections.push(
      '',
      '========================================================================',
      label,
      'License: OFL-1.1',
      'URL: https://github.com/vercel/geist-font',
      '------------------------------------------------------------------------',
      readFileSync(filePath, 'utf8').trim(),
    );
  }

  return `${sections.join('\n')}\n`;
}

function thirdPartyLicensesPlugin(): Plugin {
  let cached: string | null = null;
  const getContent = (): string => {
    cached ??= collectThirdPartyLicenses();
    return cached;
  };

  return {
    name: 'third-party-licenses',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/THIRD-PARTY-LICENSES.txt') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(getContent());
          return;
        }
        next();
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-LICENSES.txt',
        source: getContent(),
      });
    },
  };
}

export default defineConfig({
  root: webDir,
  base: './',
  publicDir: resolve(webDir, 'public'),
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version ?? '0.0.0'),
  },
  plugins: [thirdPartyLicensesPlugin()],
  resolve: {
    alias: {
      'bpmn-di-gen': resolve(repoDir, 'src/index.ts'),
    },
  },
  server: {
    fs: {
      allow: [repoDir],
    },
  },
  build: {
    outDir: resolve(repoDir, 'web-dist'),
    emptyOutDir: true,
    sourcemap: false,
  },
});
