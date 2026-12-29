import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import Parser from 'web-tree-sitter';

const require = createRequire(import.meta.url);

let initialized = false;
let cppLanguage: Parser.Language | null = null;
let pythonLanguage: Parser.Language | null = null;

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  await Parser.init();
  const wasmsDir = join(dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
  cppLanguage = await Parser.Language.load(join(wasmsDir, 'tree-sitter-cpp.wasm'));
  pythonLanguage = await Parser.Language.load(join(wasmsDir, 'tree-sitter-python.wasm'));
  initialized = true;
}

export async function parseCpp(source: string): Promise<Parser.Tree> {
  await ensureInitialized();
  const parser = new Parser();
  parser.setLanguage(cppLanguage!);
  return parser.parse(source);
}

export async function parsePython(source: string): Promise<Parser.Tree> {
  await ensureInitialized();
  const parser = new Parser();
  parser.setLanguage(pythonLanguage!);
  return parser.parse(source);
}

export type SyntaxNode = Parser.SyntaxNode;
export type SyntaxTree = Parser.Tree;
