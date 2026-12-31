import { isRuleEnabled, type GmLintConfig } from '../config.ts';
import type { Diagnostic } from '../diagnostics.ts';

interface UpluginModuleEntry {
  Name?: string;
  Type?: string;
}

interface UpluginPluginEntry {
  Name?: string;
  Enabled?: boolean;
  Optional?: boolean;
}

interface UpluginJson {
  Modules?: UpluginModuleEntry[];
  Plugins?: UpluginPluginEntry[];
}

const KIND_TO_UE_TYPES: Record<string, string[]> = {
  runtime: ['Runtime', 'RuntimeNoCommandlet', 'RuntimeAndProgram', 'ClientOnly', 'ServerOnly'],
  editor: ['Editor', 'EditorNoCommandlet', 'EditorAndProgram'],
  developer: ['Developer', 'DeveloperTool'],
  tests: ['UncookedOnly', 'Editor', 'DeveloperTool'],
};

function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

function findLineForToken(content: string, token: string): number {
  const idx = content.indexOf(`"${token}"`);
  if (idx < 0) return 1;
  return content.slice(0, idx).split(/\r?\n/).length;
}

export function checkUplugin(
  file: string,
  content: string,
  config: GmLintConfig,
): Diagnostic[] {
  if (!config.uplugin || !isRuleEnabled(config, 'ue/uplugin-boundaries')) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  let parsed: UpluginJson;
  try {
    parsed = JSON.parse(content) as UpluginJson;
  } catch (err) {
    diagnostics.push({
      file,
      line: 1,
      column: 1,
      rule: 'ue/uplugin-boundaries',
      message: `Invalid JSON in ${file}: ${err instanceof Error ? err.message : String(err)}`,
    });
    return diagnostics;
  }

  const { bannedPlugins, allowedPlugins, optionalPlugins, checkModuleKinds } = config.uplugin;
  const plugins = parsed.Plugins ?? [];

  for (const plugin of plugins) {
    const name = plugin.Name;
    if (!name) continue;
    const line = findLineForToken(content, name);

    if (bannedPlugins && bannedPlugins.length > 0) {
      const matched = bannedPlugins.find((pat) => matchesGlob(name, pat));
      if (matched) {
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'ue/uplugin-boundaries',
          message: `Plugin dependency "${name}" is disallowed in ${file} (matched bannedPlugins pattern "${matched}").`,
        });
      }
    }

    if (optionalPlugins && optionalPlugins.length > 0) {
      const matched = optionalPlugins.find((pat) => matchesGlob(name, pat));
      if (matched && plugin.Optional !== true) {
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'ue/uplugin-boundaries',
          message: `Plugin dependency "${name}" in ${file} must declare "Optional": true.`,
        });
      }
    }

    if (allowedPlugins && allowedPlugins.length > 0 && plugin.Optional !== true) {
      const allowed = allowedPlugins.some((pat) => matchesGlob(name, pat));
      if (!allowed) {
        diagnostics.push({
          file,
          line,
          column: 1,
          rule: 'ue/uplugin-boundaries',
          message: `Required plugin dependency "${name}" is not in allowedPlugins for ${file}.`,
        });
      }
    }
  }

  if (checkModuleKinds) {
    const modules = parsed.Modules ?? [];
    for (const uMod of modules) {
      if (!uMod.Name || !uMod.Type) continue;
      const configured = config.modules.find((m) => m.name === uMod.Name);
      if (!configured) continue;
      const validTypes = KIND_TO_UE_TYPES[configured.kind] ?? [];
      if (!validTypes.includes(uMod.Type)) {
        diagnostics.push({
          file,
          line: findLineForToken(content, uMod.Name),
          column: 1,
          rule: 'ue/uplugin-boundaries',
          message: `Module "${uMod.Name}" has Type "${uMod.Type}" in ${file}, which does not match configured kind "${configured.kind}" (expected one of: ${validTypes.join(', ')}).`,
        });
      }
    }
  }

  return diagnostics;
}
