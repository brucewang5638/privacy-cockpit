import type { Plugin } from 'vite';

// 保留单一翻译源。构建时按语言和命名空间分包，两个语言包仍可同步初始化。
export function localeChunks(): Plugin {
  const namespace = 'virtual:cockpit-codex-locale/';
  const modules = new Map<string, string>();
  return {
    name: 'cockpit-locale-chunks',
    apply: 'build',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id.startsWith(namespace)) return '\0' + id;
      if (importer?.endsWith('/src/i18n/index.ts') && /^\.\.\/locales\/(en|zh-CN)\.json$/.test(id)) {
        return this.resolve(id, importer, { skipSelf: true }).then(resolved =>
          resolved ? resolved.id + '.cockpit-locale.js' : null,
        );
      }
    },
    async load(id) {
      if (id.startsWith('\0' + namespace)) return modules.get(id);
      if (!id.endsWith('.cockpit-locale.js')) return;
      const file = id.slice(0, -'.cockpit-locale.js'.length);
      this.addWatchFile(file);
      const { readFile } = await import('node:fs/promises');
      const { codex, ...common } = JSON.parse(await readFile(file, 'utf8'));
      const key = namespace + file.split('/').pop()!.replace('.json', '');
      modules.set('\0' + key, 'export default ' + JSON.stringify(codex));
      return 'import codex from ' + JSON.stringify(key) + '; export default { ...' + JSON.stringify(common) + ', codex };';
    },
  };
}
